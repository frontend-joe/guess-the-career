import { clubKey, normalizeName, sqlite } from "../db/client.ts";
import { coveredRun } from "./squadNumbers.ts";
import { normalizeClubAlias } from "../services/scraper.ts";
import { generalType } from "./general.ts";
import { deriveList, getListDef, listSummaries } from "./randomLists.ts";
import { ROUND_GROUPS, getGroup, isFrom } from "./continents.ts";
import { POSITION_BUCKETS } from "./positions.ts";

// Football Tenable — 10-answer list rounds.
//
// Rounds are derived from career_statistics + footballers at query time, so a
// round's answers stay correct as the scraped data improves. A "candidate" is
// any (type + params + metric) combination that currently yields >= MIN_ANSWERS
// players; the admin browses candidates and picks the ones to schedule.

export const MIN_ANSWERS = 10;
export const ROUND_SIZE = 10;

export type Metric = "goals" | "apps";

export interface TenableAnswer {
  footballer_id: number | null;
  name: string;
  nationality: string | null;
  photo_url: string | null;
  value: number;
  /** Shown next to the value, e.g. "apps", "goals", "£m", "#". */
  unit?: string;
  /**
   * How the value should READ on the board badge, when the number cannot speak
   * for itself: "6,650", "17.1m". Football answers have no use for it — a goal
   * tally is already the number you want — but one formatting rule cannot serve
   * river kilometres and country populations at once, so an authored round says
   * what its badge says.
   */
  display?: string;
  /**
   * Other names this answer is accepted under: the Yellow River is the Huang
   * He, Czechia is the Czech Republic. Spelling tolerance is the matcher's job;
   * this is for the answers that are genuinely called something else, which no
   * amount of edit distance reaches.
   */
  aliases?: string[];
}

export interface Candidate {
  type: string;
  params: Record<string, string>;
  metric: Metric;
  title: string;
  answer_count: number;
}

// Reserve / youth sides pollute club rounds ("Bayern Munich and Bayern Munich II"),
// so exclude them. Mirrors reserveRe in services/football.ts, which can't be used
// here because SQLite has no REGEXP by default.
export const NOT_RESERVE = (col: string) => `
  ${col} NOT LIKE '% II'   AND ${col} NOT LIKE '% III' AND ${col} NOT LIKE '% IV'
  AND ${col} NOT LIKE '% B' AND ${col} NOT LIKE '% C'
  AND ${col} NOT LIKE '%Reserve'  AND ${col} NOT LIKE '%Reserves'
  AND ${col} NOT LIKE '%Youth'    AND ${col} NOT LIKE '%Academy'
  AND ${col} NOT LIKE '%Under-%'  AND ${col} NOT LIKE '%U2_'
  AND ${col} NOT LIKE '%U1_'
`;

// Per-player, per-league totals — the base for most question types.
// Tenable is built from the Premier League and the Championship only.
// (ROUND_LEAGUES below widens the leagues a round may be ABOUT; this list is
// what decides which clubs the rounds know, and what a club is called.)
//
// An allow-list rather than a deny-list: the data holds 100+ competitions whose
// names collide across countries and eras ("Primera División" is five different
// top flights; "First Division" is England's TOP flight pre-1992 and its SECOND
// tier after), and every one of those is a wrong answer waiting to happen.
// Both club and league rounds are restricted to these, so every round is drawn
// from the same two competitions.
// "First Division" here means England's pre-1992 top flight only. The 1992-2004
// First Division was the second tier and is stored as "EFL Championship", and
// the Belgian, Scottish, Cypriot and Irish First Divisions are left under their
// raw division name — see migration 0082.
export const ALLOWED_LEAGUES = [
  "Premier League",
  "EFL Championship",
  "First Division",
  "Serie A",
  "La Liga",
  "Bundesliga",
];
const ALLOWED_LEAGUES_SQL = ALLOWED_LEAGUES.map((l) => `'${l}'`).join(", ");

// League One is a league the rounds ASK about, and not one that qualifies a
// club for a round of its own.
//
// The two were the same list until now because the six above happened to be
// both. They are different questions. "League One players named Danny" is a
// good board — a thousand players and sixty-eight thousand appearances sit
// under that name, fifth deepest in the database, and the men at the top of it
// are Grigg, Akinfenwa, Sharp and Rhodes. "Most appearances for Accrington
// Stanley" is not: a club that has never been above the third tier is in here
// only through whichever of its players happened to be scraped for some other
// reason, and ten deep it would be a board of strangers.
//
// So the wider list decides which leagues a round can be about, and
// ALLOWED_LEAGUES keeps its old job of deciding which clubs exist as far as
// the rounds are concerned. Keeping the club list still also keeps the club
// NAMES still: CLUB_BY_URL picks a club's spelling by counting the players it
// has in these leagues, and a league's worth of new rows tipping that count
// would silently move every round selected under the old name — see migration
// 0140, which cleaned up the last time it happened.
export const ROUND_LEAGUES = [...ALLOWED_LEAGUES, "League One"];
const ROUND_LEAGUES_SQL = ROUND_LEAGUES.map((l) => `'${l}'`).join(", ");
const IN_ROUND_LEAGUE = `COALESCE(cs.league, cs.division) IN (${ROUND_LEAGUES_SQL})`;

// Club rounds ask "most appearances FOR THIS CLUB", so they count every league
// appearance for that club, not only the ones in our five leagues. Birmingham
// City's second tier was called "First Division" until 2004, so filtering rows
// by league threw away 200 of Bryan Hughes' 248 appearances. The allow-list
// still decides WHICH CLUBS get rounds — a club qualifies if it ever played in
// one of the five — but not which of its rows count.
// Some sources spell leagues differently ("LaLiga" in the transfer windows), so
// match on a squashed, lower-cased form.
const ALLOWED_LEAGUES_LOOSE = ALLOWED_LEAGUES.map(
  (l) => `'${l.toLowerCase().replace(/ /g, "")}'`,
).join(", ");


// Roughly a quarter of players have no "Career statistics" table on Wikipedia
// (Dede, Solano) — but their infobox career IS scraped into career_stints with
// club totals. Recover those by working out which league the club was in
// DURING that spell, from the seasons other players' career_statistics record
// for the same club. Aston Villa is a Premier League club in 2004-05 and a
// Championship club in 2016-17; the season is what settles it, not the club.
// EVERY division, not just the five we build rounds from. The unanimity test
// below has to see the divisions we don't use, or a spell that straddled them
// looks unanimous: Birmingham City were in the First Division until 2002 and
// the Premier League after, so judging by Premier League rows alone credited a
// player's whole Birmingham career to the Premier League.
// Prefer club_seasons: it's scraped from the club's own "List of seasons"
// article, so it states every season outright instead of inferring them from
// whichever players happen to have career statistics. Fall back to that
// inference only for clubs with no seasons article.
//
// The two sources are never mixed for the same club-SEASON. Career statistics
// are sparse and occasionally mislabelled, and one stray row would add a
// second distinct league to a club-season the article already settles — which
// the unanimity test below reads as a straddled spell and throws away.
//
// Per season, though, not per club. This used to switch the inference off for
// every year of any club with an article, however little of the club's history
// that article covered — and "List of Udinese Calcio seasons" starts at
// 2000-01. Paolo Poggi's five years at Udinese, 172 appearances, resolved to
// nothing, and his Serie A total came out as the 83 he made at Torino, Roma
// and Piacenza. Bierhoff's and Amoroso's career statistics name the league for
// those very seasons; they were simply never consulted, because the article
// had an opinion about a different decade.
//
// Excluding by season keeps the reason the two were separated in the first
// place: where the article speaks it still wins outright, and the only rows
// now admitted cover seasons it says nothing about, which have nothing to
// contradict. A club_seasons row with no league settles nothing either, so it
// does not suppress anything.
export const CLUB_SEASON_LEAGUE = `
  SELECT club, season_year AS yr, league
  FROM club_seasons
  GROUP BY 1, 2, 3
  UNION
  SELECT REPLACE(club, ' (loan)', '') AS club,
         CAST(SUBSTR(season, 1, 4) AS INTEGER) AS yr,
         COALESCE(league, division) AS league
  FROM career_statistics cst
  WHERE COALESCE(league, division) IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM club_seasons a
      WHERE a.club = REPLACE(cst.club, ' (loan)', '')
        AND a.season_year = CAST(SUBSTR(cst.season, 1, 4) AS INTEGER)
        AND a.league IS NOT NULL
    )
  GROUP BY 1, 2, 3
`;

// A stint's apps are a single total, so it can only be credited to a league if
// EVERY season it spans was in that same league (HAVING COUNT(DISTINCT) = 1).
// Spells straddling a promotion or relegation are dropped rather than guessed.
// Club rounds don't need the league worked out — "total appearances for Leeds"
// counts every division. So for club totals, take a missing-stats player's
// stints at any qualifying club as they are. John Sheridan's 230 Leeds
// appearances were in the old Second Division, which the league-resolved
// version below (rightly) can't attribute, and he vanished from Leeds rounds.
// A club's canonical name, keyed by the Wikipedia article it links to.
//
// An infobox spells a club the way it was spelled at the time. Joe Bradford
// played 1920–35 for "Birmingham", which did not become Birmingham City until
// 1943 — so his 249 goals, more than anybody has scored for that club, sat in
// the database unreachable by a round keyed on the modern name. Wikipedia
// already knows they are one club: the infobox links "Birmingham" straight at
// Birmingham_City_F.C.
//
// So the link is the identity and the text is only a label. `clubs` holds
// several spellings per article ("Bournemouth", "AFC Bournemouth"), so the one
// chosen is the one the career-statistics tables actually use — anything else
// would be a name ALLOWED_CLUBS and club_seasons have never heard of.
const CLUB_BY_URL = `
  SELECT url, club FROM (
    SELECT c.wikipedia_url AS url, c.name AS club,
           ROW_NUMBER() OVER (
             PARTITION BY c.wikipedia_url ORDER BY cc.n DESC, c.name
           ) AS rn
    FROM clubs c
    JOIN (
      -- PLAYERS in leagues we build rounds from, not rows in the whole table.
      -- Row count picked the wrong name in production: something spells
      -- Birmingham City "Birmingham" often enough to win on rows, while
      -- having two goalscorers to the real name's hundred-odd. Counting the
      -- players a round would actually be made of settles it the way the
      -- rounds do, and restricting to allowed leagues means the name chosen
      -- is always one ALLOWED_CLUBS contains.
      SELECT REPLACE(cs.club, ' (loan)', '') AS club,
             COUNT(DISTINCT cs.footballer_id) AS n
      FROM career_statistics cs
      WHERE COALESCE(cs.league, cs.division) IN (${ALLOWED_LEAGUES_SQL})
      GROUP BY REPLACE(cs.club, ' (loan)', '')
    ) cc ON cc.club = c.name
    WHERE c.wikipedia_url IS NOT NULL
  )
  WHERE rn = 1
`;

// A career-statistics row's club, under the name the rest of the database uses
// for it — the same chain the stint branch below has had all along, finally
// applied to the table the boards are actually built from.
//
// Strip the loan arrow and marker, fold the alias map, then let the club's
// ARTICLE settle the spelling. Without it the boards took career_statistics
// at its word, and one club written two ways was two clubs: Hellas Verona and
// Verona each had their own round with half the players on it, and Dario
// Šimić's four seasons at "Internazionale Milano" were not Inter Milan's as
// far as any round was concerned.
const CS_CLUB_RAW = `normalize_club_alias(REPLACE(REPLACE(cs.club, '→ ', ''), ' (loan)', ''))`;
// The same two ways in a stint has: the row's own link, or the name's entry in
// the clubs table. Aliased first, so "Internazionale Milano" asks the clubs
// table about "Inter Milan" rather than about a name it has never heard of.
const CS_CLUB_URL = `COALESCE(cs.club_wikipedia_url, ccn.wikipedia_url)`;
const CS_CLUB = `COALESCE(ccbu.club, ${CS_CLUB_RAW})`;
const CS_CLUB_JOINS = `
  LEFT JOIN clubs ccn ON ccn.name = ${CS_CLUB_RAW}
  LEFT JOIN (${CLUB_BY_URL}) ccbu ON ccbu.url = ${CS_CLUB_URL}
`;

// Club rounds ask "most appearances FOR THIS CLUB", so they count every league
// appearance for that club, not only the ones in our five leagues. Birmingham
// City's second tier was called "First Division" until 2004, so filtering rows
// by league threw away 200 of Bryan Hughes' 248 appearances. The allow-list
// still decides WHICH CLUBS get rounds — a club qualifies if it ever played in
// one of the five — but not which of its rows count.
//
// Canonical names only, for the same reason PLAYER_CLUB uses them: a club that
// qualified under one spelling and was counted under another would vanish from
// the rounds entirely. CLUB_BY_URL picks the name carrying the most players in
// these leagues, so whatever it picks is a name this list already holds.
const ALLOWED_CLUBS = `
  SELECT DISTINCT ${CS_CLUB} AS club
  FROM career_statistics cs
  ${CS_CLUB_JOINS}
  WHERE COALESCE(cs.league, cs.division) IN (${ALLOWED_LEAGUES_SQL})
`;

const STINT_CLUB_RAW = `REPLACE(REPLACE(st.club, '→ ', ''), ' (loan)', '')`;

// A stint's club, under the name the rest of the database uses for it.
//
// The article wins outright wherever it gives an answer. An earlier version
// only used it where the infobox text appeared nowhere in career_statistics,
// meaning to be conservative, and that guard defeated the whole fix: one
// single row somewhere spelling the club "Birmingham" was enough to make the
// old name look "known", and Joe Bradford stayed invisible. It was also the
// slower of the two.
//
// Preferring the article is safe because CLUB_BY_URL already resolves each
// article to the spelling carrying the MOST career-statistics rows — so it is
// the dominant name by construction, not an arbitrary one.
const STINT_CLUB = `COALESCE(cbu.club, ${STINT_CLUB_RAW})`;

// How a stint reaches its article. Most stints store no link of their own —
// the first version of this joined on st.club_wikipedia_url alone and did
// nothing in production for exactly that reason. I had read Joe Bradford's
// URL off the footballer-card API, which FILLS ONE IN from the clubs table
// when the stint has none, and mistook the synthesised value for stored data.
//
// So the name is the way in: `clubs` carries "Birmingham" as a name in its own
// right, pointing at Birmingham_City_F.C., which is the whole chain this needs.
const STINT_CLUB_URL = `COALESCE(st.club_wikipedia_url, cn.wikipedia_url)`;

// Which clubs a player's career table already accounts for, one row per
// player per club, under the canonical name.
//
// This is the gate on the stint branch below, and it is per CLUB. It used to
// be per PLAYER — a single career-statistics row anywhere disqualified every
// stint that player had — which quietly punished the players whose table is
// PARTIAL. Dalian Atkinson's scraped table starts at Real Sociedad in 1990,
// so his four years at Ipswich and his season at Sheffield Wednesday were
// thrown away despite both spells sitting in career_stints with apps and
// goals on them. A player with no table at all was rescued; a player with
// most of one was not.
const CS_CLUB_KEYS = `
  SELECT DISTINCT cs.footballer_id AS fid, club_key(${CS_CLUB}) AS k
  FROM career_statistics cs
  ${CS_CLUB_JOINS}
  WHERE cs.club IS NOT NULL
`;

const STINT_CLUB_ANY = `
  SELECT st.footballer_id AS fid,
         ${STINT_CLUB} AS club,
         SUM(COALESCE(st.apps, 0))  AS apps,
         SUM(COALESCE(st.goals, 0)) AS goals
  FROM career_stints st
  LEFT JOIN clubs cn ON cn.name = ${STINT_CLUB_RAW}
  LEFT JOIN (${CLUB_BY_URL}) cbu ON cbu.url = ${STINT_CLUB_URL}
  -- An anti-join, not a correlated NOT EXISTS: the key set is built once
  -- rather than per stint row, and CS_CLUB_JOINS drags CLUB_BY_URL along
  -- with it. Same shape the youth-only exclusion uses in PLAYER_CLUB.
  LEFT JOIN (${CS_CLUB_KEYS}) csk
    ON csk.fid = st.footballer_id AND csk.k = club_key(${STINT_CLUB})
  WHERE st.stint_type = 'senior'
    -- The career table has nothing for THIS player at THIS club, so the
    -- stint is the only record of the spell there is. Where the table does
    -- cover the club it still wins outright: it is per season and per
    -- competition, and the stint is one rounded infobox total.
    AND csk.fid IS NULL
    AND ${STINT_CLUB} IN (${ALLOWED_CLUBS})
  GROUP BY st.footballer_id, ${STINT_CLUB}
`;

// A spell's appearances are one career total from the infobox, so a spell that
// straddled a promotion used to be dropped. That silently reported a partial
// sum as a complete one: Paul Parker's Man Utd years (1991-96) were discarded
// and his Premier League total came out as 8 — the four games each at Derby and
// Chelsea — instead of the ~79 he actually played.
//
// Split it instead, pro-rata by season. club_seasons says exactly which league
// the club was in each year, so the division is grounded in fact even though
// the per-season apps are not: Parker's 105 Man Utd apps over one First
// Division and four Premier League seasons give him 84, against a real 79.
//
// The denominator counts EVERY season of the spell, including leagues we build
// no rounds from, so seasons spent outside them still dilute the share. Only
// then are the allowed leagues kept.
const STINT_RESOLVED = `
  WITH spell AS (
    SELECT st.id AS sid,
           st.footballer_id AS fid,
           -- Deliberately the raw infobox spelling, NOT the canonical name
           -- STINT_CLUB_ANY uses. The rename fix belongs here too in
           -- principle, but it cannot be afforded: this club is joined to
           -- club_seasons below, and joining on an expression rather than a
           -- column defeats the index that join lives on. Measured on the
           -- real database, a Premier League round went from 119ms to 59
           -- SECONDS — a freeze that would hang a live game and block every
           -- other write for a minute. A club that changed its name is
           -- therefore still missing from LEAGUE rounds; it is on the club
           -- rounds, which is where it was actually asked for.
           ${STINT_CLUB_RAW} AS club,
           CAST(SUBSTR(st.years, 1, 4) AS INTEGER) AS y1,
           CAST(SUBSTR(st.years, -4) AS INTEGER) AS y2,
           COALESCE(st.apps, 0) AS apps,
           COALESCE(st.goals, 0) AS goals
    FROM career_stints st
    WHERE st.stint_type = 'senior'
      -- Scraped rows only displace the infobox where they can actually answer
      -- the question. Dirk Kuyt has all 21 seasons scraped and not one of them
      -- carries a division, so his six Liverpool rows — 51 goals, the right
      -- number — were filtered out for having no league, while merely existing
      -- switched off the fallback that reads Premier League off club_seasons
      -- and gets it right. Partial data was worse than none: he fell through
      -- both paths and vanished from Dutch Premier League rounds.
      --
      -- A row with an allowed league still wins, so nobody is counted twice:
      -- the fallback only runs where the career_statistics branch above
      -- contributes nothing to these leagues in the first place.
      AND NOT EXISTS (
        SELECT 1 FROM career_statistics x
        WHERE x.footballer_id = st.footballer_id
          AND COALESCE(x.league, x.division) IN (${ROUND_LEAGUES_SQL})
      )
  ),
  per_league AS (
    SELECT sp.sid, sp.fid, sp.club, sp.apps, sp.goals,
           cs.league AS league, COUNT(*) AS seasons
    FROM spell sp
    JOIN (${CLUB_SEASON_LEAGUE}) cs
      ON cs.club = sp.club AND cs.yr BETWEEN sp.y1 AND MAX(sp.y2 - 1, sp.y1)
    GROUP BY sp.sid, cs.league
  ),
  spell_total AS (
    SELECT sid, SUM(seasons) AS seasons FROM per_league GROUP BY sid
  )
  SELECT pl.fid AS fid, pl.club AS club, pl.league AS league,
         CAST(ROUND(pl.apps  * 1.0 * pl.seasons / st.seasons) AS INTEGER) AS apps,
         CAST(ROUND(pl.goals * 1.0 * pl.seasons / st.seasons) AS INTEGER) AS goals
  FROM per_league pl
  JOIN spell_total st ON st.sid = pl.sid
  WHERE pl.league IN (${ROUND_LEAGUES_SQL})
`;

let PLAYER_LEAGUE = `
  SELECT fid, league, SUM(apps) AS apps, SUM(goals) AS goals FROM (
    SELECT cs.footballer_id AS fid,
           COALESCE(cs.league, cs.division) AS league,
           SUM(COALESCE(cs.league_apps, 0))  AS apps,
           SUM(COALESCE(cs.league_goals, 0)) AS goals
    FROM career_statistics cs
    WHERE ${IN_ROUND_LEAGUE}
    GROUP BY cs.footballer_id, COALESCE(cs.league, cs.division)
    UNION ALL
    SELECT sr.fid, sr.league, sr.apps, sr.goals
    FROM (${STINT_RESOLVED}) sr
  )
  GROUP BY fid, league
`;

// Everything a player did, counted, with no allow-list in front of it.
//
// PLAYER_LEAGUE counts only the five leagues, and ALLOWED_CLUBS only
// clubs that have played in them. Both are right for a round whose question
// is about those leagues, and wrong for one that is not: "Brazilian
// goalkeepers" has no business excluding Rogério Ceni for spending his
// career at São Paulo.
let CAREER_TOTAL_ANY = `
  SELECT cs.footballer_id AS fid,
         SUM(COALESCE(cs.total_apps,  cs.league_apps,  0)) AS apps,
         SUM(COALESCE(cs.total_goals, cs.league_goals, 0)) AS goals
  FROM career_statistics cs
  GROUP BY cs.footballer_id
`;

// A player's whole senior career as his infobox states it.
//
// Wikipedia's infobox counts LEAGUE appearances only, one line per spell, so
// this is a smaller number than the career-statistics table gives — and it is
// the only number at all for the quarter of players whose article has no such
// table. Loan spells are their own lines and the parent club's line excludes
// them, so summing every senior line double-counts nobody. International caps
// are a different stint_type and are not a club career.
const CAREER_STINT_TOTAL = `
  SELECT footballer_id AS fid,
         SUM(COALESCE(apps,  0)) AS apps,
         SUM(COALESCE(goals, 0)) AS goals
  FROM career_stints
  WHERE stint_type = 'senior'
  GROUP BY footballer_id
`;

/**
 * The best career total the two sources can give, player by player.
 *
 * "Footballers named Thomas (most career appearances)" is the one round whose
 * question names no league and no club, so there is nothing to scope the count
 * to — and it was scoped anyway, to the six divisions in ALLOWED_LEAGUES, by
 * reusing the league-scoped total. Thomas Vermaelen played 420 games and the board
 * credited him with 153: Arsenal, Barcelona and Roma, with six years at Ajax
 * and two at Vissel Kobe struck out, along with every cup and European night
 * anywhere. Sixteenth on a board he belongs in the top half of, under a title
 * that says "career".
 *
 * Counting the statistics table alone is not the fix either. It does not exist
 * for roughly a quarter of players, and on that same board Partey, Gravesen,
 * Helveg, Helmer, Michael Thomas and Geoff Thomas have no row in it — six of
 * the ten would have vanished to repair the one.
 *
 * So take whichever source says more. Where both exist the table wins, because
 * it counts cups and the infobox does not; where only the infobox exists it is
 * the whole answer rather than a zero. Per column, because a career can be
 * fully described for appearances and not for goals.
 */
let CAREER_BEST_TOTAL = `
  SELECT fid, MAX(apps) AS apps, MAX(goals) AS goals
  FROM (
    SELECT fid, apps, goals FROM (${CAREER_TOTAL_ANY})
    UNION ALL
    SELECT fid, apps, goals FROM (${CAREER_STINT_TOTAL})
  )
  GROUP BY fid
`;

// A club somebody was only ever a boy at.
//
// Wikipedia's career-statistics table sometimes carries a line for an
// academy season — David Seaman has "Leeds United 1981–82", nil in the
// league and a single appearance under Other — and that line was enough to
// make him one of Leeds United's goalkeepers. Nobody in a room would say he
// played for Leeds, and his own infobox agrees: Leeds is his YOUTH career
// and his senior career starts at Peterborough.
//
// Appearances cannot separate the two cases. Ali Al-Habsi signed for West
// Bromwich Albion as a senior keeper and never got on, nought everywhere,
// and he belongs on that board. What separates them is what the club was TO
// the player, which is exactly what the infobox's two sections say.
//
// Only youth-and-never-senior counts. A club that appears in both — came
// through the academy and then played — is a club they played for, and the
// row stays. Matching is by club_key on each side, because the statistics
// table and the infobox spell the same club differently often enough
// ("Verona" against "Hellas Verona") that anything stricter would throw out
// real spells.
const YOUTH_ONLY_CLUB = `
  SELECT y.footballer_id AS fid, club_key(y.club) AS k
  FROM career_stints y
  WHERE y.stint_type = 'youth'
    AND NOT EXISTS (
      SELECT 1 FROM career_stints sr
      WHERE sr.footballer_id = y.footballer_id
        AND sr.stint_type = 'senior'
        AND club_key(REPLACE(REPLACE(sr.club, '→ ', ''), ' (loan)', '')) = club_key(y.club)
    )
`;

// Every (nation, group) pair there is, as something a query can JOIN.
//
// A nation belongs to a continent AND, often, to a region inside it — Brazil
// is South America and nothing else, Serbia is Europe and Eastern Europe — so
// this is deliberately not a lookup of one slug per nation. One row per pair
// is exactly what the per-group loop used to express by running the query
// once per group, and grouping by the slug reproduces its counts.
const GROUP_NATIONS: [string, string][] = ROUND_GROUPS.flatMap((g) =>
  g.nations.map((n) => [n.trim().toLowerCase(), g.slug] as [string, string]),
);
const GROUP_VALUES = `VALUES ${GROUP_NATIONS.map(() => "(?, ?)").join(", ")}`;
const GROUP_PARAMS = GROUP_NATIONS.flat();

let PLAYER_CLUB = `
  SELECT fid, club, SUM(apps) AS apps, SUM(goals) AS goals FROM (
    -- All competitions, not just the league: "most goals for Real Madrid"
    -- means 242 for Puskás, not his 156 La Liga goals. Cup and European
    -- scoring is part of what a player did for a club, and the league-only
    -- figure reads as plain wrong against the number everyone knows.
    -- COALESCE down to the league column for the ~1% of rows with no total.
    SELECT cs.footballer_id AS fid,
           ${CS_CLUB} AS club,
           SUM(COALESCE(cs.total_apps,  cs.league_apps,  0)) AS apps,
           SUM(COALESCE(cs.total_goals, cs.league_goals, 0)) AS goals
    FROM career_statistics cs
    ${CS_CLUB_JOINS}
    LEFT JOIN (${YOUTH_ONLY_CLUB}) yo
      ON yo.fid = cs.footballer_id AND yo.k = club_key(${CS_CLUB})
    WHERE cs.club IS NOT NULL
      AND ${NOT_RESERVE(CS_CLUB)}
      AND ${CS_CLUB} IN (${ALLOWED_CLUBS})
      AND yo.k IS NULL
    GROUP BY cs.footballer_id, ${CS_CLUB}
    UNION ALL
    SELECT sc.fid, sc.club, sc.apps, sc.goals
    FROM (${STINT_CLUB_ANY}) sc
    WHERE ${NOT_RESERVE('sc.club')}
  )
  GROUP BY fid, club
`;


const metricCol = (m: Metric) => (m === "apps" ? "apps" : "goals");

// "Wolverhampton Wanderers'" not "Wolverhampton Wanderers's".
const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);
const metricWord = (m: Metric) => (m === "apps" ? "appearances" : "goals");

// "French Fulham players", not "France Fulham players".
//
// Nationality is stored as the country — which is right for a clue card, where
// "France" is a fact about the player — but a title is a sentence, and a
// sentence wants the adjective. There is no rule that derives one: -ish, -ian,
// -ese, -i and the handfuls that share nothing with their country's name are
// all live, so this is a list. Anything missing falls through unchanged, which
// reads as it does today rather than inventing a word.
//
// Two notes on the awkward entries. Both Congos answer to "Congolese"; only one
// of them has the players to ever reach a board, so the collision is theoretical.
// "Serbia and Montenegro" and the other compound states keep their country name,
// because "Serbian and Montenegrin Fulham players" says something else entirely.
const DEMONYMS: Record<string, string> = {
  Albania: "Albanian",
  Algeria: "Algerian",
  Angola: "Angolan",
  Argentina: "Argentine",
  Armenia: "Armenian",
  Australia: "Australian",
  Austria: "Austrian",
  Barbados: "Barbadian",
  Belarus: "Belarusian",
  Belgium: "Belgian",
  Benin: "Beninese",
  Bermuda: "Bermudian",
  "Bosnia and Herzegovina": "Bosnian",
  Brazil: "Brazilian",
  Bulgaria: "Bulgarian",
  "Burkina Faso": "Burkinabé",
  Burundi: "Burundian",
  Cameroon: "Cameroonian",
  Canada: "Canadian",
  "Cape Verde": "Cape Verdean",
  "Cayman Islands": "Caymanian",
  "Central African Republic": "Central African",
  Chile: "Chilean",
  China: "Chinese",
  Colombia: "Colombian",
  Congo: "Congolese",
  "Costa Rica": "Costa Rican",
  Croatia: "Croatian",
  Cuba: "Cuban",
  Cyprus: "Cypriot",
  "Czech Republic": "Czech",
  Czechia: "Czech",
  "DR Congo": "Congolese",
  Denmark: "Danish",
  "Dominican Republic": "Dominican",
  Ecuador: "Ecuadorian",
  Egypt: "Egyptian",
  England: "English",
  Estonia: "Estonian",
  Finland: "Finnish",
  France: "French",
  Gabon: "Gabonese",
  Gambia: "Gambian",
  Georgia: "Georgian",
  Germany: "German",
  Ghana: "Ghanaian",
  Gibraltar: "Gibraltarian",
  Greece: "Greek",
  Grenada: "Grenadian",
  Guinea: "Guinean",
  "Guinea-Bissau": "Bissau-Guinean",
  Guyana: "Guyanese",
  Haiti: "Haitian",
  Honduras: "Honduran",
  Hungary: "Hungarian",
  Iceland: "Icelandic",
  India: "Indian",
  Iran: "Iranian",
  Iraq: "Iraqi",
  Ireland: "Irish",
  Israel: "Israeli",
  Italy: "Italian",
  "Ivory Coast": "Ivorian",
  Jamaica: "Jamaican",
  Japan: "Japanese",
  Kenya: "Kenyan",
  Kosovo: "Kosovan",
  Latvia: "Latvian",
  Liberia: "Liberian",
  Lithuania: "Lithuanian",
  Luxembourg: "Luxembourgish",
  Mali: "Malian",
  Malta: "Maltese",
  Mexico: "Mexican",
  Moldova: "Moldovan",
  Montenegro: "Montenegrin",
  Montserrat: "Montserratian",
  Morocco: "Moroccan",
  Mozambique: "Mozambican",
  Netherlands: "Dutch",
  "New Zealand": "New Zealand",
  Nigeria: "Nigerian",
  "North Macedonia": "Macedonian",
  "Northern Ireland": "Northern Irish",
  Norway: "Norwegian",
  Oman: "Omani",
  Pakistan: "Pakistani",
  Panama: "Panamanian",
  Paraguay: "Paraguayan",
  Peru: "Peruvian",
  Philippines: "Filipino",
  Poland: "Polish",
  Portugal: "Portuguese",
  Romania: "Romanian",
  Russia: "Russian",
  Réunion: "Réunionese",
  "Saudi Arabia": "Saudi",
  Scotland: "Scottish",
  Senegal: "Senegalese",
  Serbia: "Serbian",
  "Sierra Leone": "Sierra Leonean",
  Slovakia: "Slovak",
  Slovenia: "Slovenian",
  "South Africa": "South African",
  "South Korea": "South Korean",
  Spain: "Spanish",
  Sweden: "Swedish",
  Switzerland: "Swiss",
  Suriname: "Surinamese",
  Tanzania: "Tanzanian",
  Togo: "Togolese",
  "Trinidad and Tobago": "Trinidadian",
  Tunisia: "Tunisian",
  Turkey: "Turkish",
  "U.S.": "American",
  USA: "American",
  Uganda: "Ugandan",
  Ukraine: "Ukrainian",
  "United States": "American",
  Uruguay: "Uruguayan",
  Uzbekistan: "Uzbek",
  Venezuela: "Venezuelan",
  Wales: "Welsh",
  Yugoslavia: "Yugoslav",
  Zaire: "Zairean",
  Zambia: "Zambian",
  Zimbabwe: "Zimbabwean",
};

export const demonym = (country: string) => DEMONYMS[country] ?? country;

export interface TenableType {
  slug: string;
  /**
   * Which game this type belongs to. Football is the default because every
   * type written before there was a second category is one of its.
   */
  category?: string;
  label: string;
  description: string;
  /** Example question, shown on the admin card. */
  example: string;
  /**
   * Ordered rounds are a ranked top ten — an answer reveals at its own rank.
   * Unordered rounds ("name any 10 of the squad") have no meaningful ranking,
   * so answers fill the board in the order the player finds them.
   */
  ordered?: boolean;
  /** Unordered types ignore the metric; set this to run candidates once. */
  metricless?: boolean;
  /**
   * For types where orderedness is a property of the ROUND rather than of the
   * question shape. A football type is one or the other for good — "most
   * capped" is always a ranking, "name the squad" never is — but an authored
   * round decides for itself, and the ten longest rivers and ten countries
   * beginning with S are the same type.
   */
  orderedFor?(params: Record<string, string>): boolean;
  /**
   * How deep the pool has to be before this type offers a round, when
   * MIN_ANSWERS is not the right bar.
   *
   * A ranked round wants exactly ten and the tenth is the answer, so ten is
   * the bar. An unordered one asks for any ten OF a pool, and a pool of ten
   * is not "any ten" — it is every single one, with no room to forget
   * anybody. Half of the first specific-position boards were like that.
   *
   * Used by candidates() when offering a round and by the prune, so a round
   * stops being offered and stops existing on the same test.
   */
  minAnswers?: number;
  /**
   * A board where one answer per GROUP is the whole game: ten Arsenal
   * players, no two of them the same nationality.
   *
   * Every other unordered type asks for ten of a pool and takes any ten. This
   * one asks for ten of a pool under a constraint, which is the first rule in
   * the game whose answer depends on what is already up there — Saka is a
   * correct answer right up until somebody says Tony Adams.
   *
   * Named rather than boolean so the next one of these (ten clubs, ten
   * decades) says which column it groups by instead of inheriting this one's.
   */
  uniqueBy?: "nationality";
  /**
   * The order inside this board is somebody else's, not ours.
   *
   * Nearly every ranked type sorts by a number and breaks the ties
   * alphabetically — the fifty-ninth minute of thought that went into
   * `ORDER BY value DESC, f.name ASC`. That tie-break is an implementation
   * detail of the query, so two players level on one goal are level, and
   * which of them the freeze happened to put tenth means nothing.
   *
   * A Ballon d'Or ranking is not like that. Eleventh is eleventh because a
   * jury said so, points or no points, and a board that promoted the eleventh
   * man over a tie would be contradicting the result it is quizzing people
   * on. See tiedForLast.
   */
  authoredOrder?: boolean;
  candidates(metric: Metric): Candidate[];
  answers(params: Record<string, string>, metric: Metric, limit?: number): TenableAnswer[];
  title(params: Record<string, string>, metric: Metric): string;
}

const ANSWER_COLS = `f.id AS footballer_id, f.name, f.nationality, f.photo_url`;

// ── 1. Name × league ──────────────────────────────────────────────────────

/**
 * Every name a player answers to, one row each, within one league.
 *
 * A board headed "players named Scott" that held Scott Parker and refused
 * Alex Scott was answering a narrower question than the one it printed. A
 * surname is a name. The round keeps its `first-name` slug and its `firstName`
 * param so the rounds already selected keep working — renaming them would
 * orphan every one of them — but the question it asks is now the wider one.
 *
 * UNION and not UNION ALL: a player whose first name and surname are the same
 * word is one answer on that board, not two.
 *
 * It reads `pl`, so every query using it declares that CTE first.
 */
const NAMED_IN_LEAGUE = (col: string) => `
  SELECT pl.league AS league, pl.fid AS fid, f.first_name AS nm, pl.${col} AS value
  FROM pl JOIN footballers f ON f.id = pl.fid
  WHERE f.first_name IS NOT NULL AND f.first_name <> '' AND pl.${col} > 0
  UNION
  SELECT pl.league, pl.fid, f.surname, pl.${col}
  FROM pl JOIN footballers f ON f.id = pl.fid
  WHERE f.surname IS NOT NULL AND f.surname <> '' AND pl.${col} > 0
`;

const firstName: TenableType = {
  slug: "first-name",
  label: "Name",
  description: "Players sharing a name, first or last, ranked within one league.",
  example: "Players named James with the most Premier League goals",
  title: (p, m) => `${p.league} players named ${p.firstName} (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE}), named AS (${NAMED_IN_LEAGUE(col)})
       SELECT league, nm AS firstName, COUNT(*) AS n
       FROM named
       GROUP BY league, nm
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { league: string; firstName: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { league: r.league, firstName: r.firstName },
      metric,
      title: this.title({ league: r.league, firstName: r.firstName }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE}), named AS (${NAMED_IN_LEAGUE(col)})
       SELECT ${ANSWER_COLS}, named.value AS value
       FROM named JOIN footballers f ON f.id = named.fid
       WHERE named.league = ? AND named.nm = ?
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.league, p.firstName) as TenableAnswer[];
  },
};

// ── 2. Surname initial × league ──────────────────────────────────────────────

// Which letter round a surname belongs to.
//
// SQLite's UPPER is ASCII-only, so "Özil" and "Østenstad" bucketed under Ö and
// Ø — letters that are not BETWEEN 'A' AND 'Z', so those players fell out of
// every letter round rather than landing in a wrong one. Mesut Özil has 19
// Premier League goals and was simply absent from the O board.
//
// normalize() is the same accent folding the guess matcher uses, which is what
// makes this right rather than merely different: a name is bucketed by the
// letter a person would say it starts with, and matched by the same rule.
//
// Only the FIRST character goes through it. Folding the whole surname would
// be the same answer at several times the work, and this runs over every
// player in the league on each derivation.
//
// The outer SUBSTR keeps the result one character. A few letters transliterate
// to two — ß to "ss", þ to "th" — and "TH" is BETWEEN 'A' AND 'Z', so without
// it an Icelandic surname would quietly invent a letter round called TH.
const SURNAME_INITIAL = `UPPER(SUBSTR(normalize(SUBSTR(f.surname, 1, 1)), 1, 1))`;

const surnameInitial: TenableType = {
  slug: "surname-initial",
  label: "Surname letter",
  description: "Top of a league filtered to one surname initial.",
  example: "Most Premier League goals by players whose surname begins with C",
  title: (p, m) => `${p.league} players, surnames starting ${p.letter} (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT pl.league AS league, ${SURNAME_INITIAL} AS letter, COUNT(*) AS n
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE f.surname IS NOT NULL AND f.surname <> '' AND pl.${col} > 0
         AND ${SURNAME_INITIAL} BETWEEN 'A' AND 'Z'
       GROUP BY pl.league, letter
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { league: string; letter: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { league: r.league, letter: r.letter },
      metric,
      title: this.title({ league: r.league, letter: r.letter }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT ${ANSWER_COLS}, pl.${col} AS value
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE pl.league = ? AND ${SURNAME_INITIAL} = ? AND pl.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.league, p.letter.toUpperCase()) as TenableAnswer[];
  },
};

// ── 2b. Surname length × league ──────────────────────────────────────────────
// Letters only — spaces, hyphens and apostrophes don't count, so "Le Saux" is 6
// and "O'Shea" is 6.
const SURNAME_LETTERS = `LENGTH(REPLACE(REPLACE(REPLACE(f.surname, ' ', ''), '-', ''), '''', ''))`;
// Only 4-letter surnames make a good round: longer buckets are large and
// vague, and 3-letter surnames are too rare to ever reach ten (the whole
// Premier League has four — Lee, Obi, Flo, Foe).
const SURNAME_LENGTHS = [4];

const surnameLength: TenableType = {
  slug: "surname-length",
  label: "Surname length",
  description: "Top of a league filtered to surnames of an exact letter count.",
  example: "Most Premier League goals by players with a 4-letter surname",
  title: (p, m) => `${p.league} players with ${p.length}-letter surnames (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT pl.league AS league, ${SURNAME_LETTERS} AS len, COUNT(*) AS n
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE f.surname IS NOT NULL AND f.surname <> '' AND pl.${col} > 0
         AND ${SURNAME_LETTERS} IN (${SURNAME_LENGTHS.join(", ")})
       GROUP BY pl.league, len
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { league: string; len: number; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { league: r.league, length: String(r.len) },
      metric,
      title: this.title({ league: r.league, length: String(r.len) }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT ${ANSWER_COLS}, pl.${col} AS value
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE pl.league = ? AND ${SURNAME_LETTERS} = ? AND pl.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.league, parseInt(p.length, 10)) as TenableAnswer[];
  },
};

// ── 3. Common name (all leagues combined) ────────────────────────────

/**
 * Every name a player answers to, one row each, over a whole career.
 *
 * The league-bound sibling of this is NAMED_IN_LEAGUE; this one asks the
 * question with the league taken off, so a Tomas who played in Portugal and a
 * Tomas who played in Scotland are on the same board. That is the point of it:
 * a first name is a thread that runs across every league at once, and a round
 * that cut it at a border would be a smaller idea.
 *
 * Matched through normalize(), so accents do not split a board: Tomáš
 * Rosický and Tomas Brolin are both answers to "footballers named Tomas",
 * which is how anybody saying the name out loud means it. The spelling the
 * title shows is the unaccented one when the database holds one, because that
 * is the spelling a player will type.
 *
 * It reads `tot`, so every query using it declares that CTE first.
 */
const NAMED_IN_CAREER = (col: string) => `
  SELECT tot.fid AS fid, f.first_name AS nm, tot.${col} AS value
  FROM tot JOIN footballers f ON f.id = tot.fid
  WHERE f.first_name IS NOT NULL AND f.first_name <> '' AND tot.${col} > 0
  UNION
  SELECT tot.fid, f.surname, tot.${col}
  FROM tot JOIN footballers f ON f.id = tot.fid
  WHERE f.surname IS NOT NULL AND f.surname <> '' AND tot.${col} > 0
`;

const surname: TenableType = {
  slug: "surname",
  label: "Common name",
  description: "Players sharing a name, first or last, ranked by career league totals.",
  example: "Name 10 footballers named Tomas",
  title: (p, m) => `Footballers named ${p.surname} (most career ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH tot AS (${CAREER_BEST_TOTAL}), named AS (${NAMED_IN_CAREER(col)})
       SELECT COALESCE(MIN(CASE WHEN LOWER(nm) = normalize(nm) THEN nm END), MIN(nm)) AS surname,
              COUNT(DISTINCT fid) AS n
       FROM named
       GROUP BY normalize(nm)
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { surname: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { surname: r.surname },
      metric,
      title: this.title({ surname: r.surname }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    // GROUP BY, because a man called Tomas Tomas matches both halves of the
    // union and would otherwise hold two slots on his own board.
    return sqlite.prepare(
      `WITH tot AS (${CAREER_BEST_TOTAL}), named AS (${NAMED_IN_CAREER(col)})
       SELECT ${ANSWER_COLS}, MAX(named.value) AS value
       FROM named JOIN footballers f ON f.id = named.fid
       WHERE normalize(named.nm) = normalize(?)
       GROUP BY f.id
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.surname) as TenableAnswer[];
  },
};

// ── 4. Nationality × league ──────────────────────────────────────────────────
const nationality: TenableType = {
  slug: "nationality",
  label: "Nationality",
  description: "Top of a league filtered to one nationality.",
  example: "Most Premier League goals by Dutch players",
  title: (p, m) => `${demonym(p.nationality)} ${p.league} players (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT pl.league AS league, f.nationality AS nationality, COUNT(*) AS n
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE f.nationality IS NOT NULL AND f.nationality <> '' AND pl.${col} > 0
       GROUP BY pl.league, f.nationality
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { league: string; nationality: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { league: r.league, nationality: r.nationality },
      metric,
      title: this.title({ league: r.league, nationality: r.nationality }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT ${ANSWER_COLS}, pl.${col} AS value
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE pl.league = ? AND f.nationality = ? AND pl.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.league, p.nationality) as TenableAnswer[];
  },
};

// ── 4b. Continent or region × league ─────────────────────────────────────────
//
// The same question as the club one next door, asked of a league: "Eastern
// European Serie A players", "Scandinavian Premier League players". A league
// is the wider net of the two — a club's Scandinavians are a handful, a
// league's are a generation — so this is where the smaller regions get boards
// at all.
const continentLeague: TenableType = {
  slug: "continent-league",
  label: "Where they are from, in a league",
  description: "Top of a league filtered to one continent or region.",
  example: "Most Serie A appearances by Eastern European players",
  title: (p, m) =>
    `${getGroup(p.continent)?.adjective ?? p.continent} ${p.league} players (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    // ONE scan, grouped by league AND group, rather than the whole
    // PLAYER_LEAGUE fold re-run once per continent. See GROUP_NATIONS: that
    // loop was the single most expensive thing in the candidate sweep, and
    // it was computing the identical fold a dozen times to filter it a dozen
    // different ways.
    const rows = sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE}), grp(nation, slug) AS (${GROUP_VALUES})
       SELECT pl.league AS league, grp.slug AS slug, COUNT(*) AS n
       FROM pl
       JOIN footballers f ON f.id = pl.fid
       JOIN grp ON grp.nation = LOWER(f.nationality)
       WHERE pl.${col} > 0
       GROUP BY pl.league, grp.slug
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all(...GROUP_PARAMS) as { league: string; slug: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { continent: r.slug, league: r.league },
      metric,
      title: this.title({ continent: r.slug, league: r.league }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    const group = getGroup(p.continent);
    if (!group) return [];
    const ph = group.nations.map(() => "?").join(", ");
    return sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT ${ANSWER_COLS}, pl.${col} AS value
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE pl.league = ? AND LOWER(f.nationality) IN (${ph}) AND pl.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.league, ...group.nations.map((n) => n.toLowerCase())) as TenableAnswer[];
  },
};

// ── 5. Club ──────────────────────────────────────────────────────────────────
const club: TenableType = {
  slug: "club",
  label: "Club",
  description: "A club's all-time leaders.",
  example: "Most league appearances for Liverpool",
  title: (p, m) => `${p.club} players (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pc AS (${PLAYER_CLUB})
       SELECT pc.club AS club, COUNT(*) AS n
       FROM pc JOIN footballers f ON f.id = pc.fid
       WHERE pc.${col} > 0
       GROUP BY pc.club
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { club: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club },
      metric,
      title: this.title({ club: r.club }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pc AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, pc.${col} AS value
       FROM pc JOIN footballers f ON f.id = pc.fid
       WHERE pc.club = ? AND pc.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.club) as TenableAnswer[];
  },
};

// ── 6. League all-time ───────────────────────────────────────────────────────
const leagueAllTime: TenableType = {
  slug: "league",
  label: "League all-time",
  description: "The outright top ten of a league.",
  example: "Most Premier League goals of all time",
  title: (p, m) => `${p.league} players (most ${metricWord(m)} of all time)`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT pl.league AS league, COUNT(*) AS n
       FROM pl WHERE pl.${col} > 0
       GROUP BY pl.league HAVING n >= ${MIN_ANSWERS} ORDER BY n DESC`,
    ).all() as { league: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { league: r.league },
      metric,
      title: this.title({ league: r.league }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pl AS (${PLAYER_LEAGUE})
       SELECT ${ANSWER_COLS}, pl.${col} AS value
       FROM pl JOIN footballers f ON f.id = pl.fid
       WHERE pl.league = ? AND pl.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.league) as TenableAnswer[];
  },
};

// ── 6b. A club's men, measured in somebody else's league ────────────────
//
// "Name any Barcelona player with the most Premier League goals." The two
// facts are both already here and have never been asked together: who turned
// out for a club, and what a player did in a league. Crossing them makes a
// question about CAREERS rather than about a club or a league — Luis Suárez
// is the answer because of Liverpool, and it is Barcelona that makes you
// think of him.
//
// The league is never one the club itself played in. "Barcelona players with
// the most La Liga goals" is the club round wearing a hat — the same men, in
// the same order, mostly for the same reason — and the round is worth asking
// precisely because the goals were scored SOMEWHERE ELSE. A club's own
// leagues are read off the career table rather than hard-coded, so a club
// that has been up and down carries both of its divisions.
//
// Two ways to count as a club's own league, because neither works alone.
//
// THREE PLAYERS was the original and only test, and it is still the one that
// catches a big club in an old competition: Liverpool's First Division is
// thinly covered here, but plenty of men have a row for it.
//
// It misses a small club entirely. Roughly a quarter of players have no
// career table at all, so a club whose men are mostly in that quarter clears
// no bar — Signori, Baiano, Stroppa, Roy and Petrescu all played for Foggia
// in Serie A and only Signori's table records it. "Foggia players (most Serie
// A goals)" went out as a question about where careers went when Foggia are a
// Serie A club and it is the plain club round wearing a hat. Modena, Padova
// and Treviso went the same way.
//
// So a SHARE counts too: a league holding a sixth of everything the database
// knows about a club is one of that club's divisions, however few rows that
// is. Foggia's Serie A is three rows of seven.
//
// A share rather than a second, lower count, because the thing that must not
// happen is a mislabelled row deleting a real round, and the career tables
// have them: one row has Cristiano Lucarelli in the "Premier League" at
// Shakhtar Donetsk, meaning Ukraine's. One row in twenty-eight is three per
// cent and stays noise, so Shakhtar keep a board that is Willian, Kanchelskis
// and Fernandinho — while the same single row, at a club we hold almost
// nothing else about, would have been the whole picture.
//
// club_seasons knows a club's division season by season and would settle
// several of these outright. It is not asked, and must not be: it records
// Shakhtar's league as "Premier League" thirty-six times, because that is
// what their own article calls it. A source that cannot tell Ukraine from
// England is worse than no source for a question that is entirely about which
// league is which.
const OWN_LEAGUE_PLAYERS = 3;
const OWN_LEAGUE_PERCENT = 15;

const CLUB_OWN_LEAGUE = `
  SELECT club, league FROM (
    SELECT ${CS_CLUB} AS club,
           COALESCE(cs.league, cs.division) AS league,
           COUNT(DISTINCT cs.footballer_id) AS men,
           COUNT(*) AS n,
           SUM(COUNT(*)) OVER (PARTITION BY ${CS_CLUB}) AS total
    FROM career_statistics cs
    ${CS_CLUB_JOINS}
    GROUP BY 1, 2
  )
  WHERE league IN (${ROUND_LEAGUES_SQL})
    AND (men >= ${OWN_LEAGUE_PLAYERS} OR n * 100 >= total * ${OWN_LEAGUE_PERCENT})
`;

const clubLeague: TenableType = {
  slug: "club-league",
  label: "Club in another league",
  description: "A club's players, ranked by what they did in a league the club never played in.",
  example: "Barcelona players with the most Premier League goals",
  title: (p, m) => `${p.club} players (most ${p.league} ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pc AS (${PLAYER_CLUB}),
            pl AS (${PLAYER_LEAGUE}),
            own AS (${CLUB_OWN_LEAGUE})
       SELECT pc.club AS club, pl.league AS league, COUNT(*) AS n
       FROM pc
       JOIN pl ON pl.fid = pc.fid
       LEFT JOIN own ON own.club = pc.club AND own.league = pl.league
       WHERE pl.${col} > 0 AND own.club IS NULL
       GROUP BY pc.club, pl.league
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { club: string; league: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club, league: r.league },
      metric,
      title: this.title({ club: r.club, league: r.league }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pc AS (${PLAYER_CLUB}),
            pl AS (${PLAYER_LEAGUE})
       SELECT ${ANSWER_COLS}, pl.${col} AS value
       FROM pc
       JOIN pl ON pl.fid = pc.fid
       JOIN footballers f ON f.id = pc.fid
       WHERE pc.club = ? AND pl.league = ? AND pl.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.club, p.league) as TenableAnswer[];
  },
};

// ── 7. Two clubs ─────────────────────────────────────────────────────────────
// Distinct player/club pairs, loans excluded, used by both two-clubs and
// nationality-club.
let PLAYER_CLUB_DISTINCT = `
  SELECT DISTINCT cs.footballer_id AS fid, ${CS_CLUB} AS club
  FROM career_statistics cs
  ${CS_CLUB_JOINS}
  WHERE cs.club IS NOT NULL
    AND ${NOT_RESERVE(CS_CLUB)}
    AND ${CS_CLUB} IN (${ALLOWED_CLUBS})
`;

const twoClubs: TenableType = {
  slug: "two-clubs",
  label: "Two clubs",
  description: "Players who turned out for both of a pair of clubs.",
  example: "Name 10 players who played for both Liverpool and Chelsea",
  title: (p, m) => `${p.clubA} and ${p.clubB} players (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pc AS (${PLAYER_CLUB_DISTINCT}),
            tot AS (${PLAYER_CLUB})
       SELECT a.club AS clubA, b.club AS clubB, COUNT(*) AS n
       FROM pc a
       JOIN pc b ON a.fid = b.fid AND a.club < b.club
       JOIN tot ta ON ta.fid = a.fid AND ta.club = a.club
       JOIN tot tb ON tb.fid = b.fid AND tb.club = b.club
       WHERE ta.${col} + tb.${col} > 0
       GROUP BY a.club, b.club
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { clubA: string; clubB: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { clubA: r.clubA, clubB: r.clubB },
      metric,
      title: this.title({ clubA: r.clubA, clubB: r.clubB }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, (ta.${col} + tb.${col}) AS value
       FROM tot ta
       JOIN tot tb ON tb.fid = ta.fid AND tb.club = ?
       JOIN footballers f ON f.id = ta.fid
       WHERE ta.club = ? AND (ta.${col} + tb.${col}) > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.clubB, p.clubA) as TenableAnswer[];
  },
};

// ── 8. Nationality at a club ─────────────────────────────────────────────────
const nationalityClub: TenableType = {
  slug: "nationality-club",
  label: "Nationality at a club",
  description: "Players of one nation who turned out for one club.",
  example: "Name 10 French players who turned out for Arsenal",
  title: (p, m) => `${demonym(p.nationality)} ${p.club} players (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT tot.club AS club, f.nationality AS nationality, COUNT(*) AS n
       FROM tot JOIN footballers f ON f.id = tot.fid
       WHERE f.nationality IS NOT NULL AND f.nationality <> '' AND tot.${col} > 0
       GROUP BY tot.club, f.nationality
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { club: string; nationality: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club, nationality: r.nationality },
      metric,
      title: this.title({ club: r.club, nationality: r.nationality }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, tot.${col} AS value
       FROM tot JOIN footballers f ON f.id = tot.fid
       WHERE tot.club = ? AND f.nationality = ? AND tot.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.club, p.nationality) as TenableAnswer[];
  },
};

// ── 8b. Position at a club (unordered — name any 10) ─────────────────────────
//
// "Arsenal goalkeepers", "Barcelona midfielders". The question a room can
// always have a go at: you do not need to know who made the most
// appearances, you need to remember who kept goal.
//
// Unordered, and not because ranking is hard — PLAYER_CLUB would rank them
// quite happily — but because the ranking would be a different question.
// "Arsenal goalkeepers by appearances" is a top ten that four people get
// three of; "name any ten Arsenal goalkeepers" is a pub argument with
// seventeen right answers, and the pool at a big club is deep enough that
// finding ten is the game. So the whole pool is the board and any ten of it
// wins, exactly like a World Cup squad.
//
// Membership is the player's WHOLE position list, which is the point. Dennis
// Bergkamp belongs on the forwards board and on the midfielders board
// because he was both, and reading only the first word of his infobox would
// leave him off one of them. See services/positions.ts.
const POSITION_PLURAL = new Map(POSITION_BUCKETS.map((b) => [b.bucket as string, b.plural]));

const IS_BUCKET = (col: string) =>
  `position_buckets(f.custom_position, f.position, f.prose_position) LIKE '%|' || ${col} || '|%'`;

// A board with no number on it.
//
// These rounds ask who was one of a group — Arsenal's goalkeepers, Brazil's
// goalkeepers — and the pool is the answer, so nothing is ranked and the row
// numbers are not drawn. An appearance count next to the name therefore
// scores nothing and explains nothing; it just looks like a ranking that
// isn't one, and it invites an argument about a figure the round never
// asked about.
//
// Both apps suppress the badge when there is no unit and the number is zero,
// which is how a squad round's shirt numbers stay off the board. Emitting
// that pair is what "no badge" means on the wire, so this needs no new app.
const NO_BADGE = "0 AS value";

// Twice the board. "Name any ten of these twelve" is not a question about
// what you know, it is a question about whether you can think of the two you
// are allowed to miss — and at ten it is a memory test with no margin at all.
const POSITION_MIN = ROUND_SIZE * 2;

const clubPosition: TenableType = {
  slug: "club-position",
  minAnswers: POSITION_MIN,
  label: "Position at a club",
  description: "Name any 10 of a club's goalkeepers, defenders, midfielders or forwards.",
  example: "Name 10 Arsenal goalkeepers",
  ordered: false,
  metricless: true,
  title: (p) => `${p.club} ${POSITION_PLURAL.get(p.position) ?? p.position}`,
  candidates() {
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT tot.club AS club, b.bucket AS bucket, COUNT(*) AS n
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN (${POSITION_BUCKETS.map((b) => `SELECT '${b.bucket}' AS bucket`).join(" UNION ALL ")}) b
         ON ${IS_BUCKET("b.bucket")}
       GROUP BY tot.club, b.bucket
       HAVING n >= ${POSITION_MIN}
       ORDER BY n DESC`,
    ).all() as { club: string; bucket: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club, position: r.bucket },
      metric: "apps" as Metric,
      title: this.title({ club: r.club, position: r.bucket }, "apps"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    // The WHOLE pool, like a World Cup squad — the room only needs any ten.
    //
    // No badge. See NO_BADGE: the question is whether they were one of the
    // club's keepers, and an appearance count answers a question nobody
    // asked — wrongly, often enough. Ali Al-Habsi signed for West Bromwich
    // Albion in 2019 and never got on; he was still one of their keepers.
    //
    // Appearances still ORDER the pool, because the snapshot is only the
    // first two hundred and the players worth having are the ones who played.
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       WHERE tot.club = ? AND ${IS_BUCKET("?")}
       ORDER BY tot.apps DESC, f.name ASC`,
    ).all(p.club, p.position) as TenableAnswer[];
  },
};

// ── 8b1. Ten nationalities at one club (unordered, one per country) ──────────
//
// "Name 10 Arsenal players, all from different countries." The pool is every
// player the club has had; the constraint is that no two of your ten share a
// nationality, so the round is not a memory test about Arsenal — it is a
// memory test about the SHAPE of Arsenal, and it plays completely differently
// from every other board in the game.
//
// What makes it worth having: the easy names run out immediately. Four people
// will shout English players and the board takes exactly one of them, and
// from there you are hunting the Icelander, the Australian, the Greek. A club
// round rewards knowing who was good; this one rewards knowing who was there.
//
// The badge is the COUNTRY rather than a number, which is the whole board in
// one column: it says what each row cost you and what is therefore gone. See
// NO_BADGE for why an appearance count would be worse than nothing here —
// this round never asked about appearances, and a row reading "0" next to a
// correct answer reads as having scored nothing.
//
// Twenty distinct nationalities to offer the round, for the reason
// POSITION_MIN exists: ten of exactly ten is not "name any ten", it is a
// recall of the entire set with no margin, and the ten-slot board would be
// asking for every country the club ever fielded.
const NATION_MIN = ROUND_SIZE * 2;

// Serbia and Montenegro flies Serbia's flag on the board, so it has to spend
// Serbia's slot: two rows with one flag are not two nationalities.
const BOARD_NATION = `CASE f.nationality WHEN 'Serbia and Montenegro' THEN 'Serbia' ELSE f.nationality END`;

const clubNationalities: TenableType = {
  slug: "club-nationalities",
  minAnswers: NATION_MIN,
  label: "Nationalities at a club",
  description: "Name 10 of a club's players, no two from the same country.",
  example: "Name 10 Arsenal players, all different nationalities",
  ordered: false,
  metricless: true,
  uniqueBy: "nationality",
  title: (p) => `${p.club} players (10 different nationalities)`,
  candidates() {
    // Counted in COUNTRIES, not in players, because countries are what the
    // board has ten slots for. A club with two hundred players and nine
    // nationalities cannot fill this board at all, and nothing downstream
    // would notice: the pool would look two hundred deep and the round would
    // stall on its tenth row forever.
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT tot.club AS club, COUNT(DISTINCT ${BOARD_NATION}) AS n
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       WHERE f.nationality IS NOT NULL AND f.nationality <> ''
       GROUP BY tot.club
       HAVING n >= ${NATION_MIN}
       ORDER BY n DESC`,
    ).all() as { club: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club },
      metric: "apps" as Metric,
      title: this.title({ club: r.club }, "apps"),
      // The number of COUNTRIES, which is what this round's depth means.
      // answer_count is shown to the admin as "how much room is in this
      // round", and the player count would answer a question nobody asked:
      // 214 is not how many goes you get, 31 is.
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    // EVERY player, not one per country. Which Englishman takes the England
    // slot is the room's choice, not the generator's — if the pool held only
    // the most-capped one, "Saka" would come back wrong on a board where
    // England was still open, which is the opposite of the round.
    //
    // The nationality rides in as the badge, so a filled row reads
    // "BUKAYO SAKA · England" and the board doubles as the list of countries
    // already spent.
    //
    // Players with no nationality on file are excluded rather than grouped:
    // they cannot take a country slot, and letting them on would fill the
    // board with rows that say nothing about the question.
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT f.id AS footballer_id, f.name, ${BOARD_NATION} AS nationality, f.photo_url,
              ${NO_BADGE}, ${BOARD_NATION} AS display
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       WHERE tot.club = ? AND f.nationality IS NOT NULL AND f.nationality <> ''
       ORDER BY tot.apps DESC, f.name ASC`,
    ).all(p.club) as TenableAnswer[];
  },
};

// ── 8b2. Position by nationality (unordered — name any 10) ───────────────────
//
// "Brazilian goalkeepers", "Italian defenders". The club round next door asks
// who kept goal for Arsenal; this asks who kept goal for Brazil's entire
// footballing history, which is a bigger room and an easier one — you do not
// need to have followed a club to have an opinion about Brazilian keepers.
//
// Ranked by career league appearances on the badge only, like the club
// version: the board is the whole pool and any ten of it wins.
const nationalityPosition: TenableType = {
  slug: "nationality-position",
  minAnswers: POSITION_MIN,
  label: "Position by nationality",
  description: "Name any 10 of a country's goalkeepers, defenders, midfielders or forwards.",
  example: "Name 10 Brazilian goalkeepers",
  ordered: false,
  metricless: true,
  title: (p) => `${demonym(p.nationality)} ${POSITION_PLURAL.get(p.position) ?? p.position}`,
  candidates() {
    // Membership is being in the database at all, not having played
    // somewhere we happen to hold a league table for. The database is
    // already a curated three thousand, so "Brazilian and a goalkeeper" is
    // the whole question.
    const rows = sqlite.prepare(
      `SELECT f.nationality AS nationality, b.bucket AS bucket, COUNT(*) AS n
       FROM footballers f
       JOIN (${POSITION_BUCKETS.map((b) => `SELECT '${b.bucket}' AS bucket`).join(" UNION ALL ")}) b
         ON ${IS_BUCKET("b.bucket")}
       WHERE f.nationality IS NOT NULL AND f.nationality <> ''
       GROUP BY f.nationality, b.bucket
       HAVING n >= ${POSITION_MIN}
       ORDER BY n DESC`,
    ).all() as { nationality: string; bucket: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { nationality: r.nationality, position: r.bucket },
      metric: "apps" as Metric,
      title: this.title({ nationality: r.nationality, position: r.bucket }, "apps"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    // No badge, for the reasons at NO_BADGE — and most sharply here. A
    // career-statistics table is what the appearance count is summed from,
    // and roughly a quarter of players on file have no such table on
    // Wikipedia at all: everything they did is in the infobox instead. Zetti
    // kept goal 155 times for São Paulo and read "0 apps" on a board of
    // Brazilian goalkeepers, which is not a hard number to argue with.
    //
    // LEFT JOIN, so those players are still answers, which they always were.
    return sqlite.prepare(
      `WITH tot AS (${CAREER_TOTAL_ANY})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM footballers f
       LEFT JOIN tot ON tot.fid = f.id
       WHERE f.nationality = ? AND ${IS_BUCKET("?")}
       ORDER BY COALESCE(tot.apps, 0) DESC, f.name ASC`,
    ).all(p.nationality, p.position) as TenableAnswer[];
  },
};

// ── 8c. Continent or region at a club ──────────────────────────────────────────────────
//
// "South American Arsenal players", "African Roma players". The nationality
// round next door asks one country at a time, which at a club is often a
// question with four answers and no board — but a club's Africans or its South
// Americans are a group everybody who follows it can picture, and nobody can
// list.
//
// Europe is deliberately not among them: see Continent.asksRounds.
const continentClub: TenableType = {
  slug: "continent-club",
  label: "Where they are from, at a club",
  description: "Players from one continent or region who turned out for one club.",
  example: "Name 10 South American players who turned out for Arsenal",
  title: (p, m) =>
    `${getGroup(p.continent)?.adjective ?? p.continent} ${p.club} players (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    // One scan grouped by club AND group, for the reason continent-league
    // does the same. See GROUP_NATIONS.
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB}), grp(nation, slug) AS (${GROUP_VALUES})
       SELECT tot.club AS club, grp.slug AS slug, COUNT(*) AS n
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN grp ON grp.nation = LOWER(f.nationality)
       WHERE tot.${col} > 0
       GROUP BY tot.club, grp.slug
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all(...GROUP_PARAMS) as { club: string; slug: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { continent: r.slug, club: r.club },
      metric,
      title: this.title({ continent: r.slug, club: r.club }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    const cont = getGroup(p.continent);
    if (!cont) return [];
    const ph = cont.nations.map(() => "?").join(", ");
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, tot.${col} AS value
       FROM tot JOIN footballers f ON f.id = tot.fid
       WHERE tot.club = ? AND LOWER(f.nationality) IN (${ph}) AND tot.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.club, ...cont.nations.map((n) => n.toLowerCase())) as TenableAnswer[];
  },
};

// ── 8b. Foreign players at an English club ───────────────────────────────────
// Which country a club belongs to, for "foreign" to mean anything.
//
// Read off the leagues it has actually played in, and ONLY the leagues one
// country uses. "Premier League" is deliberately absent: England does not own
// the name, and a career table writes Ukraine's top flight and Russia's the
// same way. One such row — Cristiano Lucarelli, Shakhtar Donetsk, 2007-08 —
// was enough to file Shakhtar as English and drop "Shakhtar Donetsk's
// foreign players" into a list of rounds built from Chelsea and Everton.
//
// English clubs lose nothing by the omission: they all have Championship or
// First Division history behind them. A club with no unambiguous league at
// all simply has no country, and gets no round, which is the right answer for
// a club we cannot place.
// Every English tier, not just the two that happen to be in ALLOWED_LEAGUES.
// Picking from that list alone cost Oldham Athletic its country — a club whose
// unambiguous history is League One and the old Second Division — and with it
// a round it had always had.
const LEAGUE_COUNTRY: Record<string, string> = {
  "First Division": "England",
  "Second Division": "England",
  "Third Division": "England",
  "Fourth Division": "England",
  "Third Division North": "England",
  "Third Division South": "England",
  "EFL Championship": "England",
  Championship: "England",
  "League One": "England",
  "League Two": "England",
  "Serie A": "Italy",
  "La Liga": "Spain",
  Bundesliga: "Germany",
};

let CLUB_COUNTRY = `
  SELECT club, country FROM (
    SELECT REPLACE(cs.club, ' (loan)', '') AS club,
           CASE COALESCE(cs.league, cs.division)
             ${Object.entries(LEAGUE_COUNTRY)
               .map(([lg, c]) => `WHEN '${lg}' THEN '${c}'`)
               .join("\n             ")}
           END AS country,
           ROW_NUMBER() OVER (
             PARTITION BY REPLACE(cs.club, ' (loan)', '')
             -- Most players decides it, for the handful of clubs that have
             -- turned out in more than one country's league.
             ORDER BY COUNT(DISTINCT cs.footballer_id) DESC
           ) AS rn
    FROM career_statistics cs
    WHERE COALESCE(cs.league, cs.division) IN (${Object.keys(LEAGUE_COUNTRY)
      .map((l) => `'${l}'`)
      .join(", ")})
    GROUP BY 1, 2
  )
  WHERE rn = 1
`;

/**
 * "Arsenal non-English strikers", not "Arsenal foreign strikers".
 *
 * "Foreign" makes the reader work out what it is foreign TO before the
 * question has started, and on a board of eleven different countries the one
 * thing worth saying is the country nobody on it is from. Naming it says the
 * same thing in the same breath and reads like a question someone would ask.
 *
 * The lookup is the one the answers already use, so a title can never claim a
 * country the board is not filtering on. A club we cannot place gets no round,
 * but a title still has to render for one frozen before its league history was
 * known, and that falls back to the old word.
 */
function notFrom(club: string): string {
  // Memoised, because candidates() calls this once per board and the lookup
  // aggregates every career row in the database. A club changing country is a
  // scrape away and a process restart behind, which is the same freshness the
  // candidate list itself has.
  let country = CLUB_COUNTRY_MEMO.get(club);
  if (country === undefined) {
    const row = sqlite
      .prepare(`WITH cc AS (${CLUB_COUNTRY}) SELECT country FROM cc WHERE club = ?`)
      .get(club) as { country: string } | undefined;
    country = row?.country ?? null;
    CLUB_COUNTRY_MEMO.set(club, country);
  }
  return country ? `non-${demonym(country)}` : "foreign";
}
const CLUB_COUNTRY_MEMO = new Map<string, string | null>();

const foreignClub: TenableType = {
  slug: "foreign-club",
  label: "Foreign players at a club",
  description: "Players from outside the club's own country who turned out for it.",
  example: "Name 10 non-English players who turned out for Chelsea",
  title: (p, m) => `${possessive(p.club)} ${notFrom(p.club)} players (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB}), cc AS (${CLUB_COUNTRY})
       SELECT tot.club AS club, COUNT(*) AS n
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN cc ON cc.club = tot.club
       WHERE tot.${col} > 0
         AND f.nationality IS NOT NULL AND f.nationality <> ''
         AND LOWER(f.nationality) <> LOWER(cc.country)
       GROUP BY tot.club
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { club: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club },
      metric,
      title: this.title({ club: r.club }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    // The country is looked up rather than passed in the params: a round
    // frozen before this was anything but English has only a club name in it,
    // and the answers still have to come out right.
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB}), cc AS (${CLUB_COUNTRY})
       SELECT ${ANSWER_COLS}, tot.${col} AS value
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN cc ON cc.club = tot.club
       WHERE tot.club = ? AND tot.${col} > 0
         AND f.nationality IS NOT NULL
         AND LOWER(f.nationality) <> LOWER(cc.country)
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.club) as TenableAnswer[];
  },
};

// ── 8c. Foreign players in one position at a club ────────────────────────────
//
// "Name 10 Middlesbrough foreign strikers." The two filters that already make
// boards on their own, crossed — and the cross is the point, because each one
// alone has gone soft at the big clubs. "Arsenal strikers" is forty names and
// four of them come free; "Arsenal's foreign players" is most of the squad for
// thirty years. Ask for the foreign ATTACKING MIDFIELDERS and the easy names
// run out in ten seconds, which is the round.
//
// It is also the one shape that makes a mid-table club as good a board as a
// giant. Middlesbrough's strikers are a long list nobody can finish; their
// foreign strikers are Juninho, Ravanelli, Branco, Boksic, Hasselbaink,
// Viduka, Yakubu — a specific era of one club, and a far better question than
// either half asked separately.
//
// Unordered, like club-position and for the same reason: the pool IS the
// answer, any ten of it wins, and a ranking would be a different question.
// Which means the pool has to be twice the board — see POSITION_MIN. A cross
// this narrow leaves most club-and-position pairs short of that, and the ones
// it leaves standing are exactly the ones worth playing.
const clubForeignPosition: TenableType = {
  slug: "club-foreign-position",
  minAnswers: POSITION_MIN,
  label: "Foreign players in a position at a club",
  description:
    "Name any 10 of a club's players in one position who came from outside its own country.",
  example: "Name 10 Middlesbrough non-English strikers",
  ordered: false,
  metricless: true,
  title: (p) => `${p.club} ${notFrom(p.club)} ${POSITION_PLURAL.get(p.position) ?? p.position}`,
  candidates() {
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB}), cc AS (${CLUB_COUNTRY})
       SELECT tot.club AS club, b.bucket AS bucket, COUNT(*) AS n
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN cc ON cc.club = tot.club
       JOIN (${POSITION_BUCKETS.map((b) => `SELECT '${b.bucket}' AS bucket`).join(" UNION ALL ")}) b
         ON ${IS_BUCKET("b.bucket")}
       WHERE f.nationality IS NOT NULL AND f.nationality <> ''
         AND LOWER(f.nationality) <> LOWER(cc.country)
       GROUP BY tot.club, b.bucket
       HAVING n >= ${POSITION_MIN}
       ORDER BY n DESC`,
    ).all() as { club: string; bucket: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club, position: r.bucket },
      metric: "apps" as Metric,
      title: this.title({ club: r.club, position: r.bucket }, "apps"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    // The whole pool, no badge, ordered by appearances — the same three
    // decisions club-position makes, for the same three reasons. See its
    // answers() and NO_BADGE.
    //
    // The country is looked up rather than carried in the params, so a round
    // frozen today still answers correctly if the club's league history is
    // rescraped tomorrow. foreign-club has always done it this way.
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB}), cc AS (${CLUB_COUNTRY})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN cc ON cc.club = tot.club
       WHERE tot.club = ? AND ${IS_BUCKET("?")}
         AND f.nationality IS NOT NULL AND f.nationality <> ''
         AND LOWER(f.nationality) <> LOWER(cc.country)
       ORDER BY tot.apps DESC, f.name ASC`,
    ).all(p.club, p.position) as TenableAnswer[];
  },
};

// ── 8c2. A club's own countrymen in one position ─────────────────────────────
//
// "Name 10 Arsenal English strikers." The mirror of the round above, and a
// different memory rather than the same one inverted. The foreign board is
// the signings everybody remembers because they arrived from somewhere; this
// one is the other half of the squad, and at an English club it reaches back
// through decades nobody is asked about — the thirty names between Ian Wright
// and Jamie Vardy, most of whom scored a dozen goals for the club and left.
//
// The country rides in the params, which is where the foreign version
// deliberately does NOT put it. There it is a filter, and a club rescraped
// into a different league must still exclude the right people. Here it is the
// QUESTION: "Arsenal English strikers" is what was asked, and it stays what
// was asked whatever the club's league table says later.
//
// Unordered and twice the board deep, as every position round is. See
// POSITION_MIN.
const clubHomePosition: TenableType = {
  slug: "club-home-position",
  minAnswers: POSITION_MIN,
  label: "A club's own countrymen in a position",
  description:
    "Name any 10 of a club's players in one position who came from the club's own country.",
  example: "Name 10 Arsenal English strikers",
  ordered: false,
  metricless: true,
  title: (p) =>
    `${p.club} ${demonym(p.nationality)} ${POSITION_PLURAL.get(p.position) ?? p.position}`,
  candidates() {
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB}), cc AS (${CLUB_COUNTRY})
       SELECT tot.club AS club, b.bucket AS bucket, cc.country AS country, COUNT(*) AS n
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN cc ON cc.club = tot.club
       JOIN (${POSITION_BUCKETS.map((b) => `SELECT '${b.bucket}' AS bucket`).join(" UNION ALL ")}) b
         ON ${IS_BUCKET("b.bucket")}
       WHERE f.nationality IS NOT NULL AND f.nationality <> ''
         AND LOWER(f.nationality) = LOWER(cc.country)
       GROUP BY tot.club, b.bucket, cc.country
       HAVING n >= ${POSITION_MIN}
       ORDER BY n DESC`,
    ).all() as { club: string; bucket: string; country: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club, position: r.bucket, nationality: r.country },
      metric: "apps" as Metric,
      title: this.title(
        { club: r.club, position: r.bucket, nationality: r.country },
        "apps",
      ),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    // The whole pool, no badge, ordered by appearances — the same three
    // decisions club-position makes, for the same three reasons. See its
    // answers() and NO_BADGE.
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       WHERE tot.club = ? AND ${IS_BUCKET("?")}
         AND LOWER(f.nationality) = LOWER(?)
       ORDER BY tot.apps DESC, f.name ASC`,
    ).all(p.club, p.position, p.nationality) as TenableAnswer[];
  },
};

// ── 8d. The academy ──────────────────────────────────────────────────────────
//
// Who was on a club's books as a boy. Wikipedia's infobox keeps a "Youth
// career" section of its own, separate from the senior one, and the scrape
// now stores it — so for the first time the database can answer a question
// the senior tables never could: not who played for Arsenal, but who was
// AT Arsenal before anybody had heard of them.
//
// It is a different memory from a club round and a better one for a room.
// Half the names are men who never played a senior minute there — the boy
// who was let go at fifteen and made his career two divisions down — and
// the other half are the graduates everybody knows. A club round rewards
// knowing who was good; this one rewards knowing where they came from.
//
// A player who came through the academy AND played for the first team is in,
// which is the whole point: Bukayo Saka is an Arsenal youth player. That is
// the one place this differs from YOUTH_ONLY_CLUB, which exists to answer
// the opposite question — whether a senior appearance row is really an
// academy season in disguise.

// A youth stint's club, under the name the rest of the database uses for it.
//
// The same chain as the senior stints next door, with one difference that
// matters: a youth row's link often points at the ACADEMY's article rather
// than the club's ("AS Roma Youth Sector"), which `clubs` has never heard
// of. So the link is tried and the aliased text is the fallback, rather than
// the other way round — and because the infobox writes a youth row's club
// under its ordinary name ("Arsenal", "Leeds United"), the fallback is
// nearly always right on its own.
const YS_CLUB_RAW = `normalize_club_alias(REPLACE(REPLACE(y.club, '→ ', ''), ' (loan)', ''))`;
const YS_CLUB = `COALESCE(ycbu.club, ${YS_CLUB_RAW})`;
const YS_CLUB_URL = `COALESCE(y.club_wikipedia_url, ycn.wikipedia_url)`;
const YS_CLUB_JOINS = `
  LEFT JOIN clubs ycn ON ycn.name = ${YS_CLUB_RAW}
  LEFT JOIN (${CLUB_BY_URL}) ycbu ON ycbu.url = ${YS_CLUB_URL}
`;

// One row per player per academy.
//
// DISTINCT because a boy can have two dated rows at the same club.
//
// And NO allow-list, which is the one place this parts company with every
// other club round in the game. ALLOWED_CLUBS asks whether a club has played
// in one of the leagues the boards are built from, and an academy has not
// played anywhere: INF Clairefontaine never entered a league in its life and
// it produced Henry, Anelka and half of France. A feeder club is not a lesser
// league club, it is a different kind of thing, and the question "who came
// through there" is a good one precisely where the senior answer is nobody.
//
// What keeps the rubbish out is the depth bar rather than a list. Infoboxes
// name hundreds of village sides once each — Stone Dominoes, Smith's Dock,
// Fos-sur-Mer — and one boy is not a round. Twenty of them at the same place
// is not an accident; it is a club that is actually feeding the game, which
// is the whole thing this round is looking for.
let PLAYER_YOUTH_CLUB = `
  SELECT DISTINCT y.footballer_id AS fid, ${YS_CLUB} AS club
  FROM career_stints y
  ${YS_CLUB_JOINS}
  WHERE y.stint_type = 'youth'
    AND y.club IS NOT NULL AND y.club <> ''
    AND ${NOT_RESERVE(YS_CLUB)}
`;

// Ten, not twenty.
//
// Every other "name any ten" round wants twice the board, because a pool of
// ten is not a question about what you know — it is every single answer there
// is, with no margin to forget anybody. An academy is the one place that
// argument comes out backwards: nobody can name ten Clairefontaine boys at
// all, and the thirteen we hold are thirteen more than a room will get to.
// The scarcity IS the round. Twenty would have thrown away the best academy
// board in the database to protect a margin nobody was going to use.
const ACADEMY_MIN = MIN_ANSWERS;

const clubYouth: TenableType = {
  slug: "club-youth",
  minAnswers: ACADEMY_MIN,
  label: "Youth at a club",
  description: "Name any 10 players who were on a club's books as a boy.",
  example: "Name 10 Arsenal youth players",
  ordered: false,
  metricless: true,
  title: (p) => `${p.club} youth players`,
  candidates() {
    const rows = sqlite.prepare(
      `WITH yc AS (${PLAYER_YOUTH_CLUB})
       SELECT yc.club AS club, COUNT(*) AS n
       FROM yc
       JOIN footballers f ON f.id = yc.fid
       GROUP BY yc.club
       HAVING n >= ${ACADEMY_MIN}
       ORDER BY n DESC`,
    ).all() as { club: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club },
      metric: "apps" as Metric,
      title: this.title({ club: r.club }, "apps"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    // No badge. The question is whether they were there, and an appearance
    // count answers something else — often with a nought, because the boy
    // who was let go is exactly the answer this round is proudest of.
    //
    // Career appearances still ORDER the pool, so the snapshot's first two
    // hundred are the names a room has a chance of reaching.
    return sqlite.prepare(
      `WITH yc AS (${PLAYER_YOUTH_CLUB}), tot AS (${CAREER_TOTAL_ANY})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM yc
       JOIN footballers f ON f.id = yc.fid
       LEFT JOIN tot ON tot.fid = yc.fid
       WHERE yc.club = ?
       ORDER BY COALESCE(tot.apps, 0) DESC, f.name ASC`,
    ).all(p.club) as TenableAnswer[];
  },
};

// ── 8e. An honour, at a club (unordered — name any 10) ───────────────────────
//
// "Name 10 Arsenal players who have won the Champions League."
//
// We scrape the honours section as a list of competitions and win counts and
// throw away the club subheading each list sits under, so a European Cup on a
// record says he won one and not who with. That is a problem only for a round
// that claims to know: "Arsenal Champions League winners" would be a title
// Arsenal have never earned. "Arsenal players who have won the Champions
// League" claims nothing of the kind and is true of all eighteen of them —
// Henry at Barcelona, Suker and Kepa and Ceballos at Real Madrid, Overmars at
// Ajax, Ray Kennedy at Liverpool, Rimmer at Villa, Havertz at Chelsea.
//
// Which is the better board. A club round rewards knowing who played there; a
// board of men who won the thing somewhere else rewards knowing where they
// went next, and at a club that has never lifted it the whole board is that
// joke. So every honour is offered and the title does the work, saying what
// the question actually asks and nothing it cannot back.
//
// Unordered for the reason club-position is: ranking Arsenal's European Cup
// winners by their Arsenal appearances answers a different question from the
// one the title asks, and would make the eleventh man a near miss for having
// played less football — not for having won less.
//
// Five spare rather than POSITION_MIN's ten. An honour pool is a narrower
// thing than a club's goalkeepers, but "any ten of fifteen" still leaves a
// room five names it is allowed to forget, which is the margin the bar is for.
const HONOUR_MIN = ROUND_SIZE + ROUND_SIZE / 2;

// The Ballon d'Or and World Player of the Year are left out, and not for want
// of data: 27 men hold one between them, which is no pool at all once it is
// cut by club, and the award already has a round of its own that quizzes the
// thing people argue about — the order of the vote.
const CLUB_HONOURS: { key: string; col: string; name: string }[] = [
  // The seven the game cares about: three English/European cups and the four
  // league titles. The scrape still records World Cups, Euros, Copas and Club
  // World Cups, but none of them makes a board — a man's international medal
  // has nothing to do with the club he is filed under here.
  //
  // `name` carries its own article, because "won the Premier League" and
  // "won Serie A" are both right and neither pattern fits the other.
  { key: "champions-league", col: "honors_champions_league", name: "the Champions League" },
  { key: "fa-cup", col: "honors_fa_cup", name: "the FA Cup" },
  { key: "league-cup", col: "honors_league_cup", name: "the League Cup" },
  { key: "premier-league", col: "honors_premier_league", name: "the Premier League" },
  { key: "bundesliga", col: "honors_bundesliga", name: "the Bundesliga" },
  { key: "la-liga", col: "honors_la_liga", name: "La Liga" },
  { key: "serie-a", col: "honors_serie_a", name: "Serie A" },
];
const HONOUR_BY_KEY = new Map(CLUB_HONOURS.map((h) => [h.key, h]));

const clubHonour: TenableType = {
  slug: "club-honour",
  minAnswers: HONOUR_MIN,
  label: "An honour at a club",
  description: "Name any 10 of a club's players who have won a given trophy or title.",
  example: "Name 10 Arsenal players who have won the Champions League",
  ordered: false,
  metricless: true,
  title: (p) =>
    `${p.club} players who have won ${HONOUR_BY_KEY.get(p.honour)?.name ?? p.honour}`,
  candidates() {
    const rows = sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT tot.club AS club, h.key AS key, COUNT(*) AS n
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       JOIN (${
        CLUB_HONOURS.map(
          (h) => `SELECT '${h.key}' AS key, f2.id AS fid
                  FROM footballers f2 WHERE f2.${h.col} > 0`,
        ).join(" UNION ALL ")
      }) h ON h.fid = f.id
       GROUP BY tot.club, h.key
       HAVING n >= ${HONOUR_MIN}
       ORDER BY n DESC`,
    ).all() as { club: string; key: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club, honour: r.key },
      metric: "apps" as Metric,
      title: this.title({ club: r.club, honour: r.key }, "apps"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    const honour = HONOUR_BY_KEY.get(p.honour);
    if (!honour) return [];
    // The whole pool, any ten of it, and no badge: see NO_BADGE. A win count
    // next to the name would read as a ranking the round never made, and for
    // all but a handful of men it would read "1".
    //
    // Appearances still order the pool, as they do for club-position — the
    // snapshot is capped, and the names worth having are the ones who played.
    return sqlite.prepare(
      `WITH tot AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM tot
       JOIN footballers f ON f.id = tot.fid
       WHERE tot.club = ? AND f.${honour.col} > 0
       ORDER BY tot.apps DESC, f.name ASC`,
    ).all(p.club) as TenableAnswer[];
  },
};

// ── 8g. An honour, by nationality ────────────────────────────────────────────
//
// "German players who have won the Champions League". The club version next
// door asks the same question of a squad; this asks it of a country, and the
// two are not the same board even where they overlap — a club's winners are
// one dressing room, a country's are a generation spread across Europe.
//
// The honour list is wider here, and deliberately. club-honour leaves the
// international medals out because a man's World Cup has nothing to do with
// the club he is filed under. A country is the other case entirely: the World
// Cup, the Euros and the Copa América are the trophies a nationality round is
// FOR, and they are the ones a room can actually argue about.
const NATION_HONOURS: typeof CLUB_HONOURS = [
  ...CLUB_HONOURS,
  { key: "world-cup", col: "honors_world_cup", name: "the World Cup" },
  { key: "euros", col: "honors_euros", name: "the Euros" },
  { key: "copa-america", col: "honors_copa_america", name: "the Copa América" },
];
const NATION_HONOUR_BY_KEY = new Map(NATION_HONOURS.map((h) => [h.key, h]));

const nationalityHonour: TenableType = {
  slug: "nationality-honour",
  minAnswers: HONOUR_MIN,
  label: "An honour, by nationality",
  description: "Name any 10 of a country's players who have won a given trophy or title.",
  example: "Name 10 German players who have won the Champions League",
  ordered: false,
  metricless: true,
  title: (p) =>
    `${demonym(p.nationality)} players who have won ${
      NATION_HONOUR_BY_KEY.get(p.honour)?.name ?? p.honour
    }`,
  candidates() {
    const rows = sqlite.prepare(
      `SELECT f.nationality AS nationality, h.key AS key, COUNT(*) AS n
       FROM footballers f
       JOIN (${
        NATION_HONOURS.map(
          (h) => `SELECT '${h.key}' AS key, f2.id AS fid
                  FROM footballers f2 WHERE f2.${h.col} > 0`,
        ).join(" UNION ALL ")
      }) h ON h.fid = f.id
       WHERE f.nationality IS NOT NULL AND f.nationality <> ''
       GROUP BY f.nationality, h.key
       HAVING n >= ${HONOUR_MIN}
       ORDER BY n DESC`,
    ).all() as { nationality: string; key: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { nationality: r.nationality, honour: r.key },
      metric: "apps" as Metric,
      title: this.title({ nationality: r.nationality, honour: r.key }, "apps"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    const honour = NATION_HONOUR_BY_KEY.get(p.honour);
    if (!honour) return [];
    // No badge, and the LEFT JOIN, for the reasons spelled out on
    // nationality-position: a win count would read as a ranking the round
    // never made, and a quarter of players have no career-statistics table to
    // be ordered by at all. They are still answers.
    return sqlite.prepare(
      `WITH tot AS (${CAREER_TOTAL_ANY})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM footballers f
       LEFT JOIN tot ON tot.fid = f.id
       WHERE f.nationality = ? AND f.${honour.col} > 0
       ORDER BY COALESCE(tot.apps, 0) DESC, f.name ASC`,
    ).all(p.nationality) as TenableAnswer[];
  },
};

// ── 8h. An honour, by continent or region ───────────────────────
//
// "Oceanian players who have won the Premier League", "African players who
// have won the Champions League". One step out from the country round above,
// and a different question rather than a looser one: a country's winners are
// a generation you can half-recite, a continent's are a list nobody has ever
// had a reason to keep. Uruguay or
// Chile alone rarely clears the bar; South America clears it for every trophy
// on the list. Oceania does not, and so is never offered.
//
// Same honour list as the nationality round, international medals included.
// They behave themselves here without a rule: "Oceanian players who have won
// the World Cup" is nobody, so the count bar never offers it, and "South
// American players who have won the Copa América" is a real pool that is
// still a real question — knowing the trophy is South American does not tell
// you who lifted it.
const continentHonour: TenableType = {
  slug: "continent-honour",
  minAnswers: HONOUR_MIN,
  label: "An honour, by continent",
  description:
    "Name any 10 of a continent or region's players who have won a given trophy or title.",
  example: "Name 10 South American players who have won the Premier League",
  ordered: false,
  metricless: true,
  title: (p) =>
    `${getGroup(p.continent)?.adjective ?? p.continent} players who have won ${
      NATION_HONOUR_BY_KEY.get(p.honour)?.name ?? p.honour
    }`,
  candidates() {
    // One scan grouped by group AND honour, for the reason continent-club
    // does the same. See GROUP_NATIONS.
    const rows = sqlite.prepare(
      `WITH grp(nation, slug) AS (${GROUP_VALUES})
       SELECT grp.slug AS slug, h.key AS key, COUNT(*) AS n
       FROM footballers f
       JOIN grp ON grp.nation = LOWER(f.nationality)
       JOIN (${
        NATION_HONOURS.map(
          (h) => `SELECT '${h.key}' AS key, f2.id AS fid
                  FROM footballers f2 WHERE f2.${h.col} > 0`,
        ).join(" UNION ALL ")
      }) h ON h.fid = f.id
       GROUP BY grp.slug, h.key
       HAVING n >= ${HONOUR_MIN}
       ORDER BY n DESC`,
    ).all(...GROUP_PARAMS) as { slug: string; key: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { continent: r.slug, honour: r.key },
      metric: "apps" as Metric,
      title: this.title({ continent: r.slug, honour: r.key }, "apps"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    const honour = NATION_HONOUR_BY_KEY.get(p.honour);
    const group = getGroup(p.continent);
    if (!honour || !group) return [];
    // No badge and a LEFT JOIN, for the reasons given on nationality-honour.
    const ph = group.nations.map(() => "?").join(", ");
    return sqlite.prepare(
      `WITH tot AS (${CAREER_TOTAL_ANY})
       SELECT ${ANSWER_COLS}, ${NO_BADGE}
       FROM footballers f
       LEFT JOIN tot ON tot.fid = f.id
       WHERE LOWER(f.nationality) IN (${ph}) AND f.${honour.col} > 0
       ORDER BY COALESCE(tot.apps, 0) DESC, f.name ASC`,
    ).all(...group.nations.map((n) => n.toLowerCase())) as TenableAnswer[];
  },
};

// ── 9. Transfer window ───────────────────────────────────────────────────────
// Naturally ranked by fee, so the metric is ignored.
const transferWindow: TenableType = {
  slug: "transfer-window",
  label: "Transfer window",
  description: "The biggest transfers of a single window, ranked by fee.",
  example: "The 10 biggest Premier League transfers of 2003–04",
  metricless: true,
  title: (p) => `Biggest ${p.league} transfers, ${p.season}`,
  candidates() {
    const rows = sqlite.prepare(
      `SELECT w.id AS windowId, w.league AS league, w.season_label AS season, COUNT(*) AS n
       FROM transfer_window_players p
       JOIN transfer_windows w ON w.id = p.window_id
       WHERE p.fee_value IS NOT NULL AND p.fee_value > 0
         AND LOWER(REPLACE(w.league, ' ', '')) IN (${ALLOWED_LEAGUES_LOOSE})
       GROUP BY w.id
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { windowId: number; league: string; season: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { windowId: String(r.windowId), league: r.league, season: r.season },
      metric: "goals" as Metric,
      title: this.title({ league: r.league, season: r.season }, "goals"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, limit = ROUND_SIZE) {
    return sqlite.prepare(
      `SELECT p.footballer_id AS footballer_id, p.player_name AS name,
              p.nationality AS nationality, f.photo_url AS photo_url,
              p.fee_value AS value, 'fee' AS unit
       FROM transfer_window_players p
       LEFT JOIN footballers f ON f.id = p.footballer_id
       WHERE p.window_id = ? AND p.fee_value IS NOT NULL AND p.fee_value > 0
       ORDER BY p.fee_value DESC, p.player_name ASC LIMIT ${limit}`,
    ).all(parseInt(p.windowId, 10)) as TenableAnswer[];
  },
};

// ── 10. Ballon d'Or ──────────────────────────────────────────────────────────
//
// The one round whose ranking was not derived from anything: a jury voted, the
// order is the order, and no amount of better data will ever move it. That
// makes it the most stable round in the game — every other football round is
// an argument with a database that keeps improving underneath it.
//
// The board's slot is the position in this list, and the badge is the vote
// count, because the gap is the story: Ronaldo beat Messi by 165 points in
// 2008 and that is worth seeing on the board.
const ballonDor: TenableType = {
  slug: "ballon-dor",
  // The jury ranked them. See TenableType.authoredOrder.
  authoredOrder: true,
  label: "Ballon d'Or",
  description: "The final voting order of a single Ballon d'Or.",
  example: "The 2008 Ballon d'Or final ranking",
  metricless: true,
  title: (p) => `The ${p.year} Ballon d'Or final ranking`,
  candidates() {
    const rows = sqlite.prepare(
      `SELECT bd.id AS ballonDorId, bd.year AS year, COUNT(*) AS n
       FROM ballon_dor_players p
       JOIN ballon_dors bd ON bd.id = p.ballon_dor_id
       GROUP BY bd.id
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY bd.year DESC`,
    ).all() as { ballonDorId: number; year: number; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { ballonDorId: String(r.ballonDorId), year: String(r.year) },
      metric: "goals" as Metric,
      title: this.title({ year: String(r.year) }, "goals"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, limit = ROUND_SIZE) {
    // The older ballots were reported as an order with no numbers attached.
    // Those years carry no unit, which is how the board knows to draw the name
    // alone rather than a badge reading zero next to a correct answer.
    //
    // Ties are left exactly as they were voted rather than broken by a rule
    // the jury never applied. Henry and Zidane both polled 14 in 2001, so they
    // take the ninth and tenth slots and both badges read 14 — which says
    // "these two are level" on the board without needing to be explained.
    return sqlite.prepare(
      `SELECT p.footballer_id AS footballer_id, p.name AS name,
              p.nationality AS nationality, f.photo_url AS photo_url,
              COALESCE(p.points, 0) AS value,
              CASE WHEN p.points IS NOT NULL THEN 'pts' END AS unit
       FROM ballon_dor_players p
       LEFT JOIN footballers f ON f.id = p.footballer_id
       WHERE p.ballon_dor_id = ?
       ORDER BY p.rank ASC, p.name ASC LIMIT ${limit}`,
    ).all(parseInt(p.ballonDorId, 10)) as TenableAnswer[];
  },
};

// ── 11. World Cup squad (unordered — name any 10) ────────────────────────────
const worldCupSquad: TenableType = {
  slug: "world-cup-squad",
  label: "World Cup squad",
  description: "Name any 10 players from a World Cup squad.",
  example: "Name 10 players from Brazil's 2002 World Cup squad",
  ordered: false,
  metricless: true,
  title: (p) => `${possessive(p.team)} ${p.year} World Cup squad`,
  candidates() {
    const rows = sqlite.prepare(
      `SELECT s.id AS squadId, s.team AS team, s.year AS year, COUNT(*) AS n
       FROM world_cup_squad_players p
       JOIN world_cup_squads s ON s.id = p.squad_id
       GROUP BY s.id
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY s.year DESC, s.team ASC`,
    ).all() as { squadId: number; team: string; year: number; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { squadId: String(r.squadId), team: r.team, year: String(r.year) },
      metric: "goals" as Metric,
      title: this.title({ team: r.team, year: String(r.year) }, "goals"),
      answer_count: r.n,
    }));
  },
  answers(p, _metric, _limit = ROUND_SIZE) {
    // Returns the WHOLE squad — the player only needs any ten of them.
    return sqlite.prepare(
      `SELECT p.footballer_id AS footballer_id, p.name AS name,
              p.nationality AS nationality, f.photo_url AS photo_url,
              COALESCE(p.shirt_number, 0) AS value, 'shirt' AS unit
       FROM world_cup_squad_players p
       LEFT JOIN footballers f ON f.id = p.footballer_id
       WHERE p.squad_id = ?
       ORDER BY COALESCE(p.shirt_number, 99), p.name`,
    ).all(parseInt(p.squadId, 10)) as TenableAnswer[];
  },
};

// ── 12. Random list (unordered — name any 10) ────────────────────────────────
//
// The Random Lists mode already asks the best questions in the database —
// full-backs over 6ft, players with an animal in their name — and they were
// only ever playable on their own, one list a day, alone in a browser. They
// are a Tenable round in every respect that matters: a rule, a pool of players
// it is true of, and no sensible way to rank them. So they become one.
//
// Unordered, like a World Cup squad: the pool is 23 to 200 deep and nobody is
// going to name all of it, so finding any ten wins. The list's own stat goes
// on the badge, because "6'2"" is the point of a height list and 188 is not.
const randomList: TenableType = {
  slug: "random-list",
  label: "Random list",
  description: "Name any 10 players a bespoke rule is true of.",
  example: "Full-backs taller than 6ft (183cm)",
  ordered: false,
  metricless: true,
  // The subtitle, not the title. "An animal in their name" is a joke you have
  // to be in on; "Players with an animal hiding in their name" is the rule,
  // and on a board where a wrong answer goes red the rule is what is owed.
  title: (p) => getListDef(p.listId)?.subtitle ?? p.listId,
  candidates() {
    return listSummaries()
      .filter((l) => l.poolCount >= MIN_ANSWERS)
      .map((l) => ({
        type: this.slug,
        params: { listId: l.id },
        metric: "goals" as Metric,
        title: l.subtitle,
        answer_count: l.poolCount,
      }));
  },
  answers(p) {
    // The WHOLE pool, like a squad: every one of them is a right answer.
    return (deriveList(p.listId) ?? []).map((pl) => ({
      footballer_id: pl.id,
      name: pl.name,
      nationality: pl.nationality,
      photo_url: pl.photo_url,
      value: pl.value,
      display: pl.stat,
    }));
  },
};

// ── 5b. Club × surname initial ───────────────────────────────────────────────
const clubSurnameInitial: TenableType = {
  slug: "club-surname-initial",
  label: "Club + surname letter",
  description: "One club's leaders, filtered to a surname initial.",
  example: "Aston Villa players, surnames starting B (most appearances)",
  title: (p, m) =>
    `${p.club} players, surnames starting ${p.letter} (most ${metricWord(m)})`,
  candidates(metric) {
    const col = metricCol(metric);
    const rows = sqlite.prepare(
      `WITH pc AS (${PLAYER_CLUB})
       SELECT pc.club AS club, ${SURNAME_INITIAL} AS letter, COUNT(*) AS n
       FROM pc JOIN footballers f ON f.id = pc.fid
       WHERE pc.${col} > 0 AND f.surname IS NOT NULL AND f.surname <> ''
         AND ${SURNAME_INITIAL} BETWEEN 'A' AND 'Z'
       GROUP BY pc.club, letter
       HAVING n >= ${MIN_ANSWERS}
       ORDER BY n DESC`,
    ).all() as { club: string; letter: string; n: number }[];
    return rows.map((r) => ({
      type: this.slug,
      params: { club: r.club, letter: r.letter },
      metric,
      title: this.title({ club: r.club, letter: r.letter }, metric),
      answer_count: r.n,
    }));
  },
  answers(p, metric, limit = ROUND_SIZE) {
    const col = metricCol(metric);
    return sqlite.prepare(
      `WITH pc AS (${PLAYER_CLUB})
       SELECT ${ANSWER_COLS}, pc.${col} AS value
       FROM pc JOIN footballers f ON f.id = pc.fid
       WHERE pc.club = ? AND ${SURNAME_INITIAL} = ? AND pc.${col} > 0
       ORDER BY value DESC, f.name ASC LIMIT ${limit}`,
    ).all(p.club, p.letter.toUpperCase()) as TenableAnswer[];
  },
};

// ── 12. Club record signings / record sales ──────────────────────────────────
//
// Both come from the same transfermarkt scrape, mirrored into two sets of
// tables, and they ask the same question from opposite ends: who a club paid
// the most for, and who it was paid the most for. One factory, two types.
//
// These are ordered, and unusually safe to order. Every other ranked type is a
// derived aggregate that shifts as the scrape improves; this one arrives
// already ranked, by fee, from the single source that priced it, so there is no
// argument about where the ninth-biggest signing sits.
//
// What the data has no room for is a TAIL. The scrape stops at ten rows per
// club, which is exactly the board, so a guess just off it cannot be told it
// came eleventh — it is a plain miss. Every other ordered type freezes fifty
// and has that feedback to give. Nothing to fix here: the eleventh-biggest
// signing is not in the data at all, and inventing a rank for it would be
// worse than saying nothing.
const PRICED = `p.fee_value IS NOT NULL AND p.fee_value > 0`;

// Transfermarkt writes "Rangers FC" and "Villarreal CF". Nobody says the suffix
// out loud, and a round title is read out loud. Title only — the stored club
// name is what the scrape keys on and is left alone.
const clubLabel = (name: string) => name.replace(/\s+(?:FC|CF)$/i, "");

// Filled in by recordTransferType below, so the clue lookup at the bottom of
// the file cannot drift from the type it belongs to.
const RECORD_TRANSFERS = new Map<string, RecordTransferTables>();

interface RecordTransferTables {
  /** Table prefix, e.g. 'record_signings'. */
  tables: string;
  /**
   * Which end of the move the OTHER club is. Both tables keep it in the same
   * `from_club` column: on a signings row it is who the player was bought
   * from, on a sales row it is who they were sold to.
   */
  otherEnd: "fromClub" | "toClub";
}

function recordTransferType(
  cfg: RecordTransferTables & {
    slug: string;
    label: string;
    description: string;
    example: string;
    /** How the title reads after the club's name. */
    noun: string;
  },
): TenableType {
  const clubs = `${cfg.tables}_clubs`;
  const players = `${cfg.tables}_players`;
  RECORD_TRANSFERS.set(cfg.slug, cfg);
  return {
    slug: cfg.slug,
    label: cfg.label,
    description: cfg.description,
    example: cfg.example,
    // Fee is the only ranking these have, and it is not goals or apps.
    metricless: true,
    title: (p) => `${possessive(clubLabel(p.club))} ${cfg.noun}`,
    candidates() {
      const rows = sqlite.prepare(
        `SELECT c.id AS clubId, c.club AS club, COUNT(*) AS n
         FROM ${players} p JOIN ${clubs} c ON c.id = p.club_id
         WHERE ${PRICED} AND c.active = 1
         GROUP BY c.id
         HAVING n >= ${MIN_ANSWERS}
         ORDER BY n DESC, c.club ASC`,
      ).all() as { clubId: number; club: string; n: number }[];
      return rows.map((r) => ({
        type: this.slug,
        params: { clubId: String(r.clubId), club: r.club },
        metric: "goals" as Metric,
        title: this.title({ club: r.club }, "goals"),
        answer_count: r.n,
      }));
    },
    answers(p, _metric, limit = ROUND_SIZE) {
      return sqlite.prepare(
        `SELECT p.footballer_id AS footballer_id, p.player_name AS name,
                p.nationality AS nationality, f.photo_url AS photo_url,
                p.fee_value AS value, 'fee' AS unit
         FROM ${players} p
         LEFT JOIN footballers f ON f.id = p.footballer_id
         WHERE p.club_id = ? AND ${PRICED}
         ORDER BY p.fee_value DESC, p.player_name ASC LIMIT ${limit}`,
      ).all(parseInt(p.clubId, 10)) as TenableAnswer[];
    },
  };
}

const recordSignings = recordTransferType({
  slug: "record-signings",
  label: "Club record signings",
  description: "The most a club has ever paid, ranked by fee.",
  example: "Arsenal's record signings",
  tables: "record_signings",
  otherEnd: "fromClub",
  noun: "record signings",
});

const recordSales = recordTransferType({
  slug: "record-sales",
  label: "Club record sales",
  description: "The most a club has ever been paid, ranked by fee.",
  example: "Southampton's biggest sales",
  tables: "record_sales",
  otherEnd: "toClub",
  noun: "biggest sales",
});

// ── Shirt number × club ─────────────────────────────────────

/**
 * "Aston Villa's last 10 number 9s" — the shirt, backwards through time.
 *
 * Every other ordered type here ranks by a number that is true of a player
 * forever: his appearances, his goals, his fee. This one ranks by WHEN, and
 * that makes it the first board whose correctness depends on what we have not
 * read as much as on what we have. A missing appearance mis-sorts a ranking;
 * a missing SEASON deletes a man from a sequence and shifts everybody below
 * him up into a rank that belongs to someone else. The room would name a real
 * Villa number 9 and watch him go red.
 *
 * So the round is confined to `coveredRun` — the unbroken stretch of seasons
 * we have actually read for that club — and refuses to exist outside it. That
 * is also why a squad entry with no matching footballer is still counted: we
 * cannot show him a photo or take his name as a guess, but we know the shirt
 * was his that year, and dropping him would quietly promote the next man.
 */
const clubShirt: TenableType = {
  slug: "club-shirt",
  label: "Shirt number",
  description: "The players who most recently wore one shirt at one club.",
  example: "Aston Villa's last 10 number 9s",
  ordered: true,
  metricless: true,
  title: (p) => `${possessive(p.club)} last 10 number ${p.number}s`,
  candidates() {
    const out: Candidate[] = [];
    const clubs = sqlite
      .prepare(`SELECT DISTINCT club FROM squad_numbers ORDER BY club`)
      .all() as { club: string }[];

    for (const { club } of clubs) {
      const run = coveredRun(club);
      if (!run) continue;
      const rows = sqlite
        .prepare(
          `SELECT number, COUNT(DISTINCT COALESCE(player_url, player_name)) AS n
           FROM squad_numbers
           WHERE club = ? AND season_year BETWEEN ? AND ?
           GROUP BY number
           HAVING n >= ${MIN_ANSWERS}
           ORDER BY number`,
        )
        .all(club, run.from, run.to) as { number: number; n: number }[];

      for (const r of rows) {
        const params = { club, number: String(r.number) };
        out.push({
          type: this.slug,
          params,
          metric: "goals" as Metric,
          title: this.title(params, "goals"),
          // The board only ever shows ten, and the pool behind it is however
          // many seasons happen to be covered — reporting the deeper number
          // would promise a round that is longer than the round.
          answer_count: ROUND_SIZE,
        });
      }
    }
    return out;
  },
  answers(p, _metric, limit = ROUND_SIZE) {
    const run = coveredRun(p.club);
    if (!run) return [];
    // One row per player: his LAST season in the shirt, which is both what
    // ranks him and what the badge shows. Ranked rather than grouped so that
    // the season on the badge is demonstrably his last one, rather than
    // whichever row a GROUP BY happened to leave standing.
    return sqlite
      .prepare(
        `SELECT footballer_id, name, nationality, photo_url, value, display
         FROM (
           SELECT f.id AS footballer_id,
                  -- Our own name for him when we have him. When we do not,
                  -- the fullest spelling the squad tables ever gave: they
                  -- write "Sinclair" as readily as "Scott Sinclair", and a
                  -- surname on its own is no label for a board.
                  COALESCE(f.name, FIRST_VALUE(sn.player_name) OVER (
                    PARTITION BY COALESCE('f' || f.id, sn.player_url, sn.player_name)
                    ORDER BY LENGTH(sn.player_name) DESC, sn.player_name ASC
                    ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
                  )) AS name,
                  f.nationality AS nationality,
                  f.photo_url AS photo_url,
                  sn.season_year AS value,
                  -- How long he had the shirt, not when he gave it back.
                  --
                  -- The badge used to show his last season alone, which told
                  -- you nothing about whether the shirt was his for a decade
                  -- or for a fortnight. Ronaldo's second spell reads 21–23 and
                  -- Beckham's reads 97–03, and the difference between those
                  -- two is most of what there is to say about a number 7.
                  --
                  -- Two digits each end, so it still crosses a century
                  -- legibly: 1996–97 through 2000–01 is 96–01. The second
                  -- year is the season's END — a man who had it for the
                  -- single season 2009–10 reads 09–10, exactly as the season
                  -- itself used to.
                  printf(
                    '%02d–%02d',
                    MIN(sn.season_year) OVER (
                      PARTITION BY COALESCE('f' || f.id, sn.player_url, sn.player_name)
                    ) % 100,
                    (MAX(sn.season_year) OVER (
                      PARTITION BY COALESCE('f' || f.id, sn.player_url, sn.player_name)
                    ) + 1) % 100
                  ) AS display,
                  ROW_NUMBER() OVER (
                    PARTITION BY COALESCE('f' || f.id, sn.player_url, sn.player_name)
                    ORDER BY sn.season_year DESC
                  ) AS rn
           FROM squad_numbers sn
           -- Both spellings, because the squad page and this database do not
           -- agree on how to write an accent. See migration 0138.
           LEFT JOIN footballers f
             ON f.wikipedia_url = sn.player_url
             OR f.wikipedia_url = sn.player_url_alt
             -- And by name when the squad table left him unlinked, because a
             -- season that writes "Dida" in plain text is still the same Dida
             -- the linked seasons point at. MIN(id) rather than a bare name
             -- match so a duplicated footballer row cannot fan this out.
             OR (sn.player_url IS NULL AND f.id = (
                   SELECT MIN(f2.id) FROM footballers f2
                   WHERE f2.name = sn.player_name))
           WHERE sn.club = ? AND sn.number = ?
             AND sn.season_year BETWEEN ? AND ?
         )
         WHERE rn = 1
         ORDER BY value DESC, name ASC
         LIMIT ${limit}`,
      )
      .all(p.club, parseInt(p.number, 10), run.from, run.to) as TenableAnswer[];
  },
};

export const TENABLE_TYPES: TenableType[] = [
  surnameInitial,
  surnameLength,
  nationality,
  continentLeague,
  club,
  clubSurnameInitial,
  leagueAllTime,
  clubLeague,
  twoClubs,
  nationalityClub,
  clubPosition,
  clubNationalities,
  nationalityPosition,
  continentClub,
  foreignClub,
  clubForeignPosition,
  clubHomePosition,
  clubYouth,
  clubHonour,
  nationalityHonour,
  continentHonour,
  transferWindow,
  ballonDor,
  worldCupSquad,
  randomList,
  recordSignings,
  recordSales,
  clubShirt,
  firstName,
  surname,
  generalType,
];

export interface TenableCategory {
  slug: string;
  label: string;
  description: string;
}

// The games Tenable is made of. One board, one set of rules, more than one
// subject — and a category is the only thing that tells them apart, from the
// admin menu down to which rounds a room is offered.
export const TENABLE_CATEGORIES: TenableCategory[] = [
  {
    slug: "football",
    label: "Football",
    description: "Derived from the footballer database — leagues, clubs, nations, names.",
  },
  {
    slug: "general",
    label: "General",
    description: "Authored lists — any subject, answers typed in by hand.",
  },
];

export function getCategory(slug: string): TenableCategory | undefined {
  return TENABLE_CATEGORIES.find((c) => c.slug === slug);
}

export function getType(slug: string): TenableType | undefined {
  return TENABLE_TYPES.find((t) => t.slug === slug);
}

// Enumerating one type's candidates costs a full fold of the career table —
// a second or two per type, and better-sqlite3 is SYNCHRONOUS, so every one
// of those seconds is a second in which the server answers nothing else. A
// room polling for its board sits behind them.
//
// The results only change when the football data does, and the admin menu
// asks for all of them every time it is opened, so they are remembered. The
// stamp is what makes that safe: three counts and a timestamp, a millisecond
// to read, and any scrape or learned name moves it. A stale count on an
// admin card would be a small lie; a stale ANSWER would be a wrong board, and
// this never caches answers.
const candidateCache = new Map<string, Candidate[]>();
let cacheStamp = "";

function dataStamp(): string {
  const f = sqlite
    .prepare("SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), '') AS u FROM footballers")
    .get() as { n: number; u: string };
  const c = sqlite
    .prepare("SELECT COUNT(*) AS n FROM career_statistics")
    .get() as { n: number };
  // Squad numbers are written by a club crawl that touches neither table
  // above, and the shirt rounds live or die on them: a season fetched for the
  // first time can open a round, and a season that turns out to be a hole can
  // close one. Both the rows and the CHECKS count, because filling a gap
  // changes which rounds are safe to offer without adding a single row.
  const sq = sqlite
    .prepare(
      `SELECT (SELECT COUNT(*) FROM squad_numbers) AS rows,
              (SELECT COUNT(*) FROM squad_number_checks) AS checks,
              (SELECT COALESCE(SUM(players_found), 0) FROM squad_number_checks) AS found,
              (SELECT COALESCE(MAX(checked_at), '') FROM squad_number_checks) AS at`,
    )
    .get() as { rows: number; checks: number; found: number; at: string };
  // SUM as well as COUNT: a re-read that finds a season has become unreadable
  // changes neither the number of checks nor the number of rows it had
  // already stored, and that is precisely the case that must close a round.
  return `${f.n}:${f.u}:${c.n}:${sq.rows}:${sq.checks}:${sq.found}:${sq.at}`;
}

function freshCache(): Map<string, Candidate[]> {
  const stamp = dataStamp();
  if (stamp !== cacheStamp) {
    candidateCache.clear();
    cacheStamp = stamp;
  }
  return candidateCache;
}

/**
 * What a club is called NOW, given what it was called when a round was
 * selected.
 *
 * The name a round stores is a label; the article is the club. CLUB_BY_URL
 * picks the spelling carrying the most players, so the day Birmingham City's
 * career tables tipped from "Birmingham" to "Birmingham City" every round
 * already selected under the old name stopped deriving anything at all — the
 * round loaded, found nobody, and left the host with a Start button that
 * would not light. Eighty-four rounds were in that state, and twelve more
 * under "AFC Bournemouth", now "Bournemouth".
 *
 * Returns the name unchanged when the clubs table has never heard of it,
 * which is the right answer for a club that was simply deleted.
 */
export function canonicalClubName(name: string): string {
  return canonicalClubNames().get(name) ?? name;
}

/**
 * Every spelling the clubs table knows, pointed at the current one.
 *
 * One query rather than one per name: CLUB_BY_URL is a window function over
 * the whole career-statistics table, and asking it five thousand times in a
 * row is how a maintenance pass turns into a gateway timeout.
 */
export function canonicalClubNames(): Map<string, string> {
  const rows = sqlite
    .prepare(
      `WITH cbu AS (${CLUB_BY_URL})
       SELECT c.name AS was, cbu.club AS now
         FROM clubs c JOIN cbu ON cbu.url = c.wikipedia_url`,
    )
    .all() as { was: string; now: string }[];
  return new Map(rows.map((r) => [r.was, r.now]));
}

/**
 * How many candidates this type has, but ONLY if it is already known.
 *
 * For the admin menu, which wants two dozen counts and must not spend two
 * dozen folds getting them. Null means "not worked out yet" rather than
 * "none" — the two are very different to a card that greys itself out at
 * zero, which is why this is nullable rather than 0.
 */
export function cachedCandidateCount(slug: string): number | null {
  return freshCache().get(slug)?.length ?? null;
}

// All candidates for a type. Metricless types (transfers, World Cup squads)
// have one natural ranking, so they're only enumerated once.
export function candidatesForType(slug: string): Candidate[] {
  const cache = freshCache();
  const hit = cache.get(slug);
  // A copy, because callers sort and filter what they are given and the
  // cached list has to survive them.
  if (hit) return [...hit];

  const t = getType(slug);
  if (!t) return [];
  const list = t.metricless
    ? t.candidates("goals")
    : [...t.candidates("goals"), ...t.candidates("apps")];
  list.sort((a, b) => b.answer_count - a.answer_count);
  cache.set(slug, list);
  return [...list];
}

// Render a round's title from its type + params, so wording changes apply to
// rounds already selected without having to re-pick them.
//
// Unordered rounds used to be prefixed "Name any 10:", on the reasoning that
// ten slots under "Defenders with 50+ senior career goals" read as THE ten
// defenders when it is any ten of forty-eight. The board says it better than
// the title can: an unordered one draws no rank numbers down the left, so the
// slots are plainly a list rather than places. The prefix was a caption on a
// picture that already made sense, and it was on the front of every title in
// the picker, where it is the one part that is the same on all of them.
export function titleFor(
  type: string,
  params: Record<string, string>,
  metric: Metric,
  fallback: string,
): string {
  // Said on the board, because without it an older player who plainly belongs
  // is turned down with nothing on screen to say why.
  const born = bornFromOf(type, params);
  const suffix = born == null ? "" : `, born ${born} onwards`;
  try {
    return (getType(type)?.title(params, metric) ?? fallback) + suffix;
  } catch {
    return fallback + suffix;
  }
}

export type Difficulty = "easy" | "medium" | "hard";

/// A pool this size or smaller is a hard round.
///
/// Ten slots out of eleven qualifying names means there is nothing to spare:
/// you are not picking the famous ones out of a crowd, you are trying to
/// remember a category that barely has ten members. "Most EFL Championship
/// goals — surname beginning with K" has exactly ten, and every one of them
/// is on the board, which sounds generous until you try to name the third.
///
/// Eleven rather than twelve or thirteen because of where the rounds
/// actually sit. A great many are bunched at ten, eleven and twelve — the
/// floor is MIN_ANSWERS — so each step up swallows a chunk of the pool:
/// eleven grades a third of the catalogue hard, twelve grades two fifths,
/// thirteen grades very nearly half, and a label half the list carries has
/// stopped saying anything.
const HARD_POOL = 11;

/// A pool this size or bigger is an easy round.
///
/// Twenty-five qualifying names for ten slots is enough that the ones you
/// think of first tend to be the ones that count.
const EASY_POOL = 25;

/**
 * How hard a round is, from the size of the pool it draws on.
 *
 * Deliberately NOT inverted for ranked rounds, which is the reading this
 * nearly got. On a ranked board the pool is also the trap count — "Most
 * Premier League appearances of all time" draws ten from seven hundred and
 * twenty-two, so Giggs lands and nine plausible names miss — and by that
 * measure a huge pool is the hard one and a pool of ten cannot be missed at
 * all.
 *
 * That measure is wrong about this game. What makes a round hard in a room
 * is supply, not precision: a big pool is a big pool of FAMOUS players, and
 * five of the all-time Premier League appearance list are names anybody
 * shouts in the first ten seconds. The thin categories are thin because they
 * are obscure, and a board you cannot miss is no help when you cannot think
 * of the tenth name at all.
 *
 * Judged on the real rounds rather than reasoned out, which is why the
 * comment is this long: the arithmetic argues the other way and the game
 * does not.
 */
export function difficultyOf(answerCount: number): Difficulty {
  if (answerCount <= HARD_POOL) return "hard";
  if (answerCount >= EASY_POOL) return "easy";
  return "medium";
}

/**
 * The name a round's own question is about, when the question is a name.
 *
 * Two round types print a name at the top of the board and fill it with
 * people who share that name, which means the question can be typed in as an
 * answer — and it reaches every player on the board at once. Everything that
 * has to refuse that guess asks here, so the multiplayer game, the solo web
 * game and the verify endpoint cannot drift apart about which word it is.
 *
 * The two types keep it under different param keys for reasons of history:
 * see NAMED_IN_LEAGUE and NAMED_IN_CAREER.
 */
export function roundOwnName(type: string, params: Record<string, string>): string | null {
  const key = type === "surname" ? "surname" : type === "first-name" ? "firstName" : null;
  if (!key) return null;
  const asked = params[key];
  return typeof asked === "string" && asked.trim() !== "" ? asked : null;
}

/** Whether a round asks about height alone. See ListDef.onlyHeight. */
export function asksHeight(type: string, params: Record<string, string>): boolean {
  return type === "random-list" && getListDef(params.listId)?.onlyHeight === true;
}

/**
 * The words a round's question hands over, on a round about a kind of word
 * rather than one name. Empty everywhere else. See ListDef.giveaway.
 */
export function roundGiveaway(type: string, params: Record<string, string>): string[] {
  return type === "random-list" ? getListDef(params.listId)?.giveaway ?? [] : [];
}

export function isOrdered(slug: string, params?: Record<string, string>): boolean {
  const t = getType(slug);
  if (!t) return true;
  if (t.orderedFor && params) return t.orderedFor(params);
  return t.ordered !== false;
}

/**
 * Does this round allow only one answer per nationality?
 *
 * Asked by the guess engine, which otherwise has no way to know that a board
 * of Arsenal players is really a board of countries. Defaults to false, so
 * every round written before this one behaves exactly as it did.
 */
export function uniqueNationality(slug: string): boolean {
  return getType(slug)?.uniqueBy === "nationality";
}

/**
 * Is this board's order the source's own, rather than our tie-break?
 *
 * Asked by the rule that lets a guess level with the last slot take it. See
 * TenableType.authoredOrder.
 */
export function authoredOrder(slug: string): boolean {
  return getType(slug)?.authoredOrder === true;
}

/** Which game a round belongs to. Anything unrecognised is football's. */
export function categoryOf(slug: string): string {
  return getType(slug)?.category ?? "football";
}

// One person, one slot. The database occasionally holds the same player
// twice — Wikipedia serves an article under both a raw-unicode URL and a
// percent-encoded one, so a scrape that looked up ".../Lothar_Matth%C3%A4us"
// did not find ".../Lothar_Matthäus" and made a second Lothar Matthäus. The
// two records carry identical career statistics, so the derivation ranked
// them side by side and a Germany Serie A board showed him on 115 twice.
//
// The URL comparison is fixed where the duplicate is created, but a board is
// worth defending in its own right: whatever the data says, a name cannot
// occupy two slots, because a guess reveals a NAME and nobody can say which
// of the two rows they meant. Overfetch, drop the repeats, then cut to size,
// so losing one still leaves a full ten.
const DUPLICATE_MARGIN = 10;

function dedupeByName(rows: TenableAnswer[]): TenableAnswer[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    // Authored rounds are left alone: their answers are typed by hand, and a
    // repeat there is somebody's deliberate list, not a scraping accident.
    if (r.footballer_id == null) return true;
    const key = normalizeName(r.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ── Only players born from a year ────────────────────────────────────────────
// Carried in the round's own params as `bornFrom`, so that everything which
// derives a board again later — a late arrival, a correction, a near miss —
// asks the question the room was actually asked.

/** The year this round starts from, or null. Never for an authored round,
 *  whose answers are not players. */
export function bornFromOf(type: string, params: Record<string, string>): number | null {
  const year = Number.parseInt(params.bornFrom ?? "", 10);
  return Number.isFinite(year) && categoryOf(type) === "football" ? year : null;
}

/** More than any pool holds. The cut comes after the filter, or a top ten of
 *  young players would be whoever is young in the first sixty. */
const WHOLE_POOL = 100_000;

/** Somebody with no birth date on file is left out. Nobody can say they are
 *  young enough, and there are a handful in nine thousand. */
function onlyBornFrom(rows: TenableAnswer[], year: number): TenableAnswer[] {
  const young = new Set(
    (sqlite
      .prepare(`SELECT id FROM footballers WHERE CAST(substr(born, 1, 4) AS INTEGER) >= ?`)
      .all(year) as { id: number }[]).map((r) => r.id),
  );
  return rows.filter((r) => r.footballer_id != null && young.has(r.footballer_id));
}

/** How many of the ten slots these answers could fill, if that is fewer than
 *  there are answers: a board of ten countries needs ten countries. */
export function fillable(type: string, rows: TenableAnswer[]): number {
  return uniqueNationality(type) ? new Set(rows.map((r) => r.nationality)).size : rows.length;
}

/**
 * A round's answers counted by birth year, for asking how many are left from
 * any year on. Slow: it derives the whole pool. See round-birth-years.ts.
 *
 * On a board of countries it is the countries that are counted, each at the
 * year of its youngest player, which is the last year it can still be named.
 */
export function birthYearsOf(
  type: string, params: Record<string, string>, metric: Metric,
): Record<string, number> {
  const { bornFrom: _, ...asked } = params;
  const rows = dedupeByName(getType(type)?.answers(asked, metric, WHOLE_POOL) ?? []);
  const born = new Map(
    (sqlite
      .prepare(`SELECT id, CAST(substr(born, 1, 4) AS INTEGER) AS year FROM footballers WHERE born IS NOT NULL`)
      .all() as { id: number; year: number }[]).map((r) => [r.id, r.year]),
  );
  const years: number[] = [];
  const youngest = new Map<string, number>();
  for (const r of rows) {
    const year = r.footballer_id == null ? undefined : born.get(r.footballer_id);
    if (!year) continue;
    if (!uniqueNationality(type)) years.push(year);
    else if (r.nationality) youngest.set(r.nationality, Math.max(year, youngest.get(r.nationality) ?? 0));
  }
  const out: Record<string, number> = {};
  for (const y of [...years, ...youngest.values()]) out[y] = (out[y] ?? 0) + 1;
  return out;
}

/**
 * Work the shared totals out once and read every round from the copy.
 *
 * ONLY for a process that derives rounds by the thousand and then exits. Each
 * round starts by totting up every player's whole career, which is nearly all
 * of its nine seconds in production, and the answer is the same every time.
 * The copies are temporary tables, so nothing but this connection sees them,
 * and they do not notice anything that changes afterwards, which is exactly
 * what a live game must never be given.
 */
export function saveTotalsForThisProcess(): void {
  const save = (name: string, query: string, ...keys: string[]): string => {
    sqlite.exec(`CREATE TEMP TABLE ${name} AS ${query}`);
    for (const key of keys) sqlite.exec(`CREATE INDEX temp.${name}_${key} ON ${name}(${key})`);
    return `SELECT * FROM temp.${name}`;
  };
  PLAYER_LEAGUE = save("saved_league", PLAYER_LEAGUE, "league", "fid");
  PLAYER_CLUB = save("saved_club", PLAYER_CLUB, "club", "fid");
  PLAYER_CLUB_DISTINCT = save("saved_club_distinct", PLAYER_CLUB_DISTINCT, "club", "fid");
  PLAYER_YOUTH_CLUB = save("saved_youth", PLAYER_YOUTH_CLUB, "fid");
  CAREER_TOTAL_ANY = save("saved_career", CAREER_TOTAL_ANY, "fid");
  CAREER_BEST_TOTAL = save("saved_best", CAREER_BEST_TOTAL, "fid");
  CLUB_COUNTRY = save("saved_country", CLUB_COUNTRY);
}

export function countBornFrom(birthYears: string, year: number): number {
  return Object.entries(JSON.parse(birthYears) as Record<string, number>)
    .reduce((n, [y, count]) => (Number(y) >= year ? n + count : n), 0);
}

export function answersForRound(
  type: string,
  params: Record<string, string>,
  metric: Metric,
  limit = ROUND_SIZE,
): TenableAnswer[] {
  const born = bornFromOf(type, params);
  const derived = getType(type)?.answers(
    params, metric, born == null ? limit + DUPLICATE_MARGIN : WHOLE_POOL,
  ) ?? [];
  // Before the namesakes are folded together, or an older man of the same name
  // would be the one kept and then filtered out, taking the younger with him.
  const rows = born == null ? derived : onlyBornFrom(derived, born);
  const deduped = dedupeByName(rows);
  // A limit is a cut-off in a RANKING: the top ten, and a tail kept to tell a
  // near miss how near it was. An unordered round has no ranking to cut — its
  // answers are a pool and every one of them is right — so cutting it would
  // quietly turn correct answers into wrong ones. Two hundred Africans who
  // played in England are two hundred right answers.
  return isOrdered(type, params) ? deduped.slice(0, limit) : deduped;
}

// Where a player actually sits in the full ordering, so a guess just off the
// board can be told how close it was. Looks a long way past the top ten.
export const NEAR_MISS_WINDOW = 15;
export function rankOf(
  type: string,
  params: Record<string, string>,
  metric: Metric,
  footballerId: number,
): { rank: number; value: number; unit?: string; display?: string } | null {
  const all = answersForRound(type, params, metric, 200);
  const i = all.findIndex((a) => a.footballer_id === footballerId);
  if (i < 0) return null;
  // `display` as well as the raw number, because on some rounds the number
  // cannot speak for itself. A shirt round's value is a season year, and the
  // chip pairing it with the round's metric read "13th (1997 goals)" — which
  // is not a wrong number so much as a number wearing somebody else's name.
  // The badge beside him on the board says 97-99; the chip now says the same.
  return { rank: i + 1, value: all[i].value, unit: all[i].unit, display: all[i].display };
}

// ── Clues ────────────────────────────────────────────────────────────────────
// The long-press hint behind a blank row. These live here rather than in the
// route because a multiplayer round has to freeze its clues at kick-off, and
// the frozen copy must be built by exactly the same code the solo game uses —
// two implementations would drift and the two games would disagree.

export interface TenableClue {
  nationality: string | null;
  position: string | null;
  years: string | null;
  club: string | null;
  clubWikiUrl: string | null;
  squadNumber: number | null;
  /**
   * How old they are, not the date they were born.
   *
   * The date was the clue for a while and it is the wrong unit: a room gets
   * "1989-02-26" and does the subtraction out loud, which is arithmetic
   * homework in the middle of a party game. The number they were going to
   * work out is the clue.
   *
   * Computed when the clue is built rather than when it is read, so a round
   * frozen today still says 36 when the recording is watched in five years.
   * Everything else in a clue is a snapshot; this is too.
   *
   * Null for a player the database knows has died — their age goes in
   * `ageAtDeath` instead, and the two are never both set. Sending them under
   * different names rather than relabelling one is what lets an app that
   * predates this show nothing at all for a dead player, which is right:
   * the old apps printed the age he WOULD have been, and Eddy Brown, who
   * died in 2012, came up on a clue card as "Age 100".
   */
  age: number | null;
  /**
   * How old they were when they died.
   *
   * Only ever set from a full death date. Several articles give the year and
   * nothing more, and a year is enough to know a man has died but not enough
   * to say how old he was — so those players get no age on the card rather
   * than one that might be twelve months out. Same rule as `age` above: a
   * clue that is wrong is worse than a clue that is missing, because the
   * room believes it and argues from it.
   */
  ageAtDeath: number | null;
  // Transfer rounds only. The career fields above describe the player; these
  // describe the MOVE, which is what the question is actually about.
  fromClub?: string | null;
  toClub?: string | null;
  fee?: string | null;
}

/**
 * The order a clue's facts are given in, most useful first.
 *
 * It lives here rather than in each app because the server now decides which
 * one arrives free with the clue and which ones the host has to ask for, and
 * that decision has to be the same on every screen and in the recording.
 *
 * Transfer fields lead: on a transfer round they are the answer's whole
 * context, and the career fields below them are mostly absent. Nationality
 * before position before club is the order somebody would give them in if
 * you asked them to describe a footballer without naming him.
 */
export const CLUE_FIELDS = [
  "fee",
  "fromClub",
  "toClub",
  "nationality",
  "position",
  "years",
  "club",
  "squadNumber",
  "age",
  // Never both: the writer sends one or the other, so a player who has died
  // gets a fact that says so rather than an age he never reached.
  "ageAtDeath",
] as const;

/**
 * Which of a clue's facts are worth offering, in the order to offer them.
 *
 * A fact the question already gave away is not a clue — on "Italian forwards"
 * the nationality and the position ARE the question — so those are dropped
 * here rather than offered and then disappointing. So is a field the frozen
 * clue has no value for.
 */
export function clueFieldsFor(
  clue: Record<string, unknown> | null | undefined,
  implied: string[],
): string[] {
  if (!clue) return [];
  return CLUE_FIELDS.filter((key) => {
    if (implied.includes(key)) return false;
    const value = clue[key];
    return value !== undefined && value !== null && value !== "";
  });
}

/**
 * Round types whose question already names a club.
 *
 * They do not imply the club CLUE, which is a different fact: the clue says
 * the club a player turned out for most, and on "Portuguese Valencia players"
 * that is Manchester United for Nani and Sporting for Miguel. Dropping it for
 * the whole board to avoid restating "Valencia" threw away the best clue on
 * the sheet for everyone it was not true of.
 */
const CLUB_ROUND_TYPES = [
  "club",
  "club-league",
  "two-clubs",
  "nationality-club",
  "foreign-club",
  "club-surname-initial",
  "continent-club",
  "club-position",
  "club-foreign-position",
  "club-home-position",
  "club-shirt",
];

/** The clubs a round has already named in its question, if any. */
export function clubsNamedBy(type: string, params?: Record<string, string>): string[] {
  if (!CLUB_ROUND_TYPES.includes(type)) return [];
  return [params?.club, params?.clubA, params?.clubB].filter((c): c is string => !!c);
}

/**
 * Round types whose question names a league.
 *
 * Not a cosmetic list: on these boards the CLUB clue is read inside that
 * league rather than across the whole career. See cluesForFootballers.
 */
const LEAGUE_ROUND_TYPES = [
  "league",
  "nationality",
  "continent-league",
  "first-name",
  "surname-initial",
  "surname-length",
  "club-league",
];

/** The league a round has already named in its question, if any. */
export function leagueNamedBy(
  type: string,
  params?: Record<string, string>,
): string | null {
  if (!LEAGUE_ROUND_TYPES.includes(type)) return null;
  return params?.league ?? null;
}

/**
 * Could this player be an answer we are simply unable to see?
 *
 * Asked only once he has been turned down. A league round places a player
 * from his own season table or, without one, from where his clubs were in the
 * years he was there. When the club's history has a hole in it he gets no
 * appearances at all, which looks exactly like never having played there.
 *
 * True only when everything else the round asks is satisfied and at least one
 * of his senior spells was at a club known to have played in this league,
 * with a year of the spell we cannot place. A spell whose every year is
 * accounted for elsewhere is a real no, and so is one at a club that has
 * never been in the league: otherwise every stranger would be a maybe.
 */
export function leagueUnknownFor(
  type: string,
  params: Record<string, string>,
  metric: Metric,
  footballerId: number,
): boolean {
  const league = leagueNamedBy(type, params);
  if (!league) return false;

  const who = sqlite
    .prepare(
      `SELECT f.nationality AS nationality, f.first_name AS firstName,
              ${SURNAME_INITIAL} AS letter, ${SURNAME_LETTERS} AS length,
              CAST(substr(f.born, 1, 4) AS INTEGER) AS year
       FROM footballers f WHERE f.id = ?`,
    )
    .get(footballerId) as
    | { nationality: string | null; firstName: string | null; letter: string | null; length: number | null; year: number | null }
    | undefined;
  if (!who) return false;
  const born = bornFromOf(type, params);
  if (born != null && !(who.year && who.year >= born)) return false;
  if (params.nationality && who.nationality !== params.nationality) return false;
  if (params.continent && !isFrom(params.continent, who.nationality)) return false;
  if (params.firstName && normalizeName(who.firstName ?? "") !== normalizeName(params.firstName)) return false;
  if (params.letter && who.letter !== params.letter.toUpperCase()) return false;
  if (params.length && who.length !== parseInt(params.length, 10)) return false;

  // His own table names a round league, so the table is what answers for him.
  // The same predicate STINT_RESOLVED switches its fallback off on.
  const tabled = sqlite
    .prepare(
      `SELECT 1 FROM career_statistics
       WHERE footballer_id = ? AND COALESCE(league, division) IN (${ROUND_LEAGUES_SQL}) LIMIT 1`,
    )
    .get(footballerId);
  if (tabled) return false;

  const spells = sqlite
    .prepare(
      `SELECT ${STINT_CLUB_RAW} AS club, st.years AS years,
              st.apps AS apps, st.goals AS goals
       FROM career_stints st
       WHERE st.footballer_id = ? AND st.stint_type = 'senior'`,
    )
    .all(footballerId) as { club: string; years: string; apps: number | null; goals: number | null }[];
  // A club round needs him to have been at the club, though not necessarily
  // while it was in this league.
  const club = params.club;
  if (club && !spells.some((s) => clubKey(s.club) === clubKey(club))) return false;

  for (const spell of spells) {
    // Nothing to find there, however the years fell.
    if (spell.apps === 0 || (metric === "goals" && spell.goals === 0)) continue;
    const from = parseInt(spell.years.slice(0, 4), 10);
    const until = parseInt(spell.years.slice(-4), 10);
    if (!Number.isInteger(from)) continue;
    const last = Math.max((Number.isInteger(until) ? until : from) - 1, from);

    const seasons = sqlite
      .prepare(
        `SELECT season_year AS yr, league FROM club_seasons WHERE club = @club
         UNION
         SELECT CAST(SUBSTR(season, 1, 4) AS INTEGER), COALESCE(league, division)
         FROM career_statistics WHERE club IN (@club, @club || ' (loan)')`,
      )
      .all({ club: spell.club }) as { yr: number; league: string | null }[];
    const inLeague = seasons.filter((s) => s.league === league).map((s) => s.yr);
    if (inLeague.length === 0) continue;

    // Appearances nobody wrote down, in years the club really was there.
    if (spell.apps == null) {
      if (inLeague.some((yr) => yr >= from && yr <= last)) return true;
      continue;
    }
    // A bare number is a cell the scrape misread, not the name of anything.
    const placed = new Set(
      seasons.filter((s) => s.league && !/^\d+$/.test(s.league)).map((s) => s.yr),
    );
    // Only years the club could plausibly have been in it: between the first
    // and last time we know it was, give or take a promotion.
    const lo = Math.min(...inLeague) - 1;
    const hi = Math.max(...inLeague) + 1;
    for (let yr = from; yr <= last; yr++) {
      if (yr >= lo && yr <= hi && !placed.has(yr)) return true;
    }
  }
  return false;
}

/**
 * The clue as the board should carry it: the same clue, unless its club is one
 * the question already named, in which case that fact is empty rather than a
 * restatement. An empty fact is dropped by clueFieldsFor like any other.
 *
 * A round that names TWO clubs is the exception, and keeps the clue. "Leeds
 * United and Newcastle United players" is answered only by men who turned out
 * for both, so the club they turned out for MOST is not a restatement of the
 * question — it is the half of the question the asker still has to choose
 * between, and the best clue on that sheet.
 *
 * Compared through normalizeClubAlias so "Man Utd" in a param and "Manchester
 * United" in a career row are recognised as the one club.
 */
export function clueForBoard<T extends { club: string | null; clubWikiUrl: string | null }>(
  type: string,
  params: Record<string, string> | undefined,
  clue: T,
): T {
  if (!clue.club) return clue;
  const key = (c: string) => normalizeClubAlias(c).toLowerCase();
  const named = clubsNamedBy(type, params).map(key);
  if (named.length > 1) return clue;
  if (!named.includes(key(clue.club))) return clue;
  return { ...clue, club: null, clubWikiUrl: null };
}

// Anything the question already gives away is suppressed — no point "hinting"
// the nationality on a Norway round.
export function impliedCluesFor(type: string, params?: Record<string, string>): string[] {
  const implied: string[] = [];
  // A random list carries its own, because the giveaway is the RULE and not
  // the shape of the question: "Full-backs over 6ft" hands you the position,
  // "An animal in their name" hands you nothing.
  if (type === "random-list" && params?.listId) {
    return getListDef(params.listId)?.impliedClues ?? [];
  }
  // club-home-position is here and club-foreign-position is not: "Arsenal
  // English strikers" says every one of them is English, while "Arsenal
  // non-English strikers" says only which country they are NOT from, and on
  // a board of eleven different ones the nationality is still the best clue
  // on the sheet.
  if (["nationality", "nationality-club", "world-cup-squad", "nationality-position", "nationality-honour", "club-home-position"].includes(type))
    implied.push("nationality");
  // Club is NOT listed here, even though a club round names a club. See
  // CLUB_ROUND_TYPES: whether the club fact restates the question depends on
  // the player, not the round, so it is decided per answer instead.
  if (["surname-length", "surname-initial", "surname", "club-surname-initial"].includes(type)) implied.push("surname");
  // "Arsenal goalkeepers" has already said what the position is, and the
  // clue card would spend a clue restating the question.
  if (["club-position", "nationality-position", "club-foreign-position", "club-home-position"].includes(type))
    implied.push("position");
  // "Aston Villa's last 10 number 9s" has already said what the shirt is, and
  // the shirt clue reads "9" on every answer — ten clues that say nothing.
  if (type === "club-shirt") implied.push("squadNumber");
  return implied;
}

// A transfer table says "DF"; a player's article says "Centre-back".
//
// The scraped transfer rows carry Transfermarkt's four-letter shorthand, which
// is both uglier than the article's own word and coarser than every other
// position clue in the game — a card that reads "DF" for Kurt Zouma is telling
// the room less than his page does. So where the row is matched to a
// footballer, the clue takes that player's own position with the same
// precedence the career clues use; the shorthand is only a fallback, spelt out
// into the word it stands for, for a row naming somebody we have no article
// for at all.
const POSITION_WORD = new Map([
  ["GK", "Goalkeeper"],
  ["DF", "Defender"],
  ["MF", "Midfielder"],
  ["FW", "Forward"],
]);

function transferPosition(
  footballerPosition: string | null,
  scraped: string | null,
): string | null {
  if (footballerPosition) return footballerPosition;
  if (!scraped) return null;
  return POSITION_WORD.get(scraped.trim().toUpperCase()) ?? scraped;
}

// A transfer round's clue is about the TRANSFER, not the career.
//
// The generic clue described the player: nationality, position, the club they
// made most appearances for, their shirt number. On "Biggest LaLiga transfers,
// 2003/04" that read "Manchester United, shirt 7" — true of Beckham, and
// nothing at all to do with the move being asked about, which is the half of
// the question that makes it guessable.
//
// Keyed by player name rather than footballer_id because a transfer row can
// name somebody the database has no footballer for at all.
export function transferCluesForWindow(windowId: number): Map<string, TenableClue> {
  const rows = sqlite.prepare(
    `SELECT p.player_name AS player_name, p.nationality AS nationality,
            p.position AS position, p.from_club AS from_club, p.to_club AS to_club,
            p.fee_text AS fee_text, p.fee_value AS fee_value,
            COALESCE(f.custom_position, f.position) AS article_position
     FROM transfer_window_players p
     LEFT JOIN footballers f ON f.id = p.footballer_id
     WHERE p.window_id = ?`,
  ).all(windowId) as {
    player_name: string;
    nationality: string | null;
    position: string | null;
    article_position: string | null;
    from_club: string | null;
    to_club: string | null;
    fee_text: string | null;
    fee_value: number | null;
  }[];

  const clues = new Map<string, TenableClue>();
  for (const r of rows) {
    clues.set(normalizeName(r.player_name).trim(), {
      nationality: r.nationality,
      position: transferPosition(r.article_position, r.position),
      years: null,
      club: null,
      clubWikiUrl: null,
      squadNumber: null,
      age: null,
      ageAtDeath: null,
      fromClub: r.from_club,
      toClub: r.to_club,
      // The written fee where there is one ("£25m"), since it is the number
      // people remember; the raw value only as a fallback.
      fee: r.fee_text ?? (r.fee_value != null ? String(r.fee_value) : null),
    });
  }
  return clues;
}

// Same idea as transferCluesForWindow, for a club's record signings or sales:
// the question is about the MOVE, so the clue is the move.
//
// Keyed by player name for the same reason — a scraped transfer row can name
// somebody the footballer database has no record of.
export function recordTransferClues(
  cfg: RecordTransferTables,
  clubId: number,
): Map<string, TenableClue> {
  const rows = sqlite.prepare(
    `SELECT p.player_name AS player_name, p.nationality AS nationality,
            p.position AS position, p.from_club AS from_club, p.fee_text AS fee_text,
            p.fee_value AS fee_value, p.season_label AS season_label,
            COALESCE(f.custom_position, f.position) AS article_position
     FROM ${cfg.tables}_players p
     LEFT JOIN footballers f ON f.id = p.footballer_id
     WHERE p.club_id = ?`,
  ).all(clubId) as {
    player_name: string;
    nationality: string | null;
    position: string | null;
    article_position: string | null;
    from_club: string | null;
    fee_text: string | null;
    fee_value: number | null;
    season_label: string | null;
  }[];

  const clues = new Map<string, TenableClue>();
  for (const r of rows) {
    clues.set(normalizeName(r.player_name).trim(), {
      nationality: r.nationality,
      position: transferPosition(r.article_position, r.position),
      // The season the move happened, under the "Years" label both apps
      // already draw. A single transfer has no career span to put there.
      years: r.season_label,
      club: null,
      clubWikiUrl: null,
      squadNumber: null,
      age: null,
      ageAtDeath: null,
      // Only the FAR end of the move is a clue. The near end is the club in
      // the question: naming Arsenal on "Arsenal's record signings" tells
      // nobody anything, and both tables keep the far end in from_club.
      fromClub: cfg.otherEnd === "fromClub" ? r.from_club : null,
      toClub: cfg.otherEnd === "toClub" ? r.from_club : null,
      // The written fee where there is one ("€116.60m"), since it is the
      // number people remember; the raw value only as a fallback.
      fee: r.fee_text ?? (r.fee_value != null ? String(r.fee_value) : null),
    });
  }
  return clues;
}

// Does this round describe moves rather than careers, and if so what are they?
//
// One dispatcher rather than a check at each call site, because there is more
// than one place that writes a board's clues: the freeze, and the rebuild after
// a guess is counted that the database did not know. The rebuild only knew
// about career clues, so correcting somebody on a transfer round used to wipe
// every fee, from and to off the board it had just rewritten.
export function moveCluesFor(
  type: string,
  params: Record<string, string>,
): Map<string, TenableClue> | null {
  if (type === "transfer-window" && params.windowId) {
    return transferCluesForWindow(parseInt(params.windowId, 10));
  }
  const record = RECORD_TRANSFERS.get(type);
  if (record && params.clubId) {
    return recordTransferClues(record, parseInt(params.clubId, 10));
  }
  return null;
}

/**
 * The real surnames of these players, as the database records them.
 *
 * Worth asking rather than guessing. Taking the last word of a name gets
 * "Sar" for Edwin van der Sar, "Gea" for David de Gea, "Jr" for Alan Kelly Jr.
 * and "Zhi" for Zheng Zhi — whose surname is Zheng, the FIRST word. The
 * footballers table already holds the answer for all of them, split when the
 * player was imported, so a board can carry it instead of a heuristic.
 *
 * Only players have one. An authored answer, or a scraped transfer row naming
 * somebody with no footballer record, has no id to look up and falls back to
 * the last word — which is the best available guess and what every board did
 * before this.
 */
export function surnamesForFootballers(ids: number[]): Map<number, string> {
  if (!ids.length) return new Map()
  const rows = sqlite
    .prepare(
      `SELECT id, surname FROM footballers
       WHERE id IN (${ids.map(() => '?').join(',')}) AND surname IS NOT NULL AND surname != ''`,
    )
    .all(...ids) as { id: number; surname: string }[]
  return new Map(rows.map((r) => [r.id, r.surname]))
}

/**
 * Whole years between a birth date and today, counted the way a person counts
 * them: your birthday has to have been and gone.
 *
 * Not days divided by 365.25, which is a year out for anybody in the week
 * either side of their birthday — and a clue that is a year wrong is worse
 * than no clue, because it is believed.
 */
function ageOn(born: string | null, today = new Date()): number | null {
  const m = born?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  let age = today.getFullYear() - y;
  // getMonth is 0-based; the stored month is not.
  if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

/**
 * Whole years between two dates, by the same rule: the birthday has to have
 * been and gone. Null unless BOTH are full dates — a death recorded as a
 * bare year cannot answer this question, and must not be made to.
 */
function ageAtDeathOf(born: string | null, died: string | null): number | null {
  const d = died?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!d) return null;
  const [y, mo, day] = d.slice(1).map(Number);
  // Built in local time, not UTC, because ageOn reads it back with
  // getFullYear/getMonth/getDate — which are local. A UTC date west of
  // Greenwich reads back as the day before, and a death date one day early
  // is an age one year wrong for anyone who died on their birthday.
  return ageOn(born, new Date(y, mo - 1, day));
}

/**
 * The clue behind each blank row.
 *
 * `league` is the league the round's question names, and it changes exactly
 * one fact: which club the clue gives. The club has always been the one a
 * player turned out for most across their whole career, which is the right
 * answer to "who is this?" and the wrong one to "who is this, on a Premier
 * League board". Jean Beausejour sat second on a Chilean Premier League
 * round under the clue "Universidad de Chile" — true of the man, and no use
 * at all to a room trying to place him at Birmingham and Wigan.
 *
 * So on a league board the club is the one they made most LEAGUE appearances
 * for IN THAT LEAGUE, and nothing at all when the career table cannot name
 * one. Nothing is deliberate: a club that never played in the league named
 * above the board is not a weak clue, it is a false one, and the card drops
 * an empty fact without leaving a gap.
 */
export function cluesForFootballers(
  ids: number[],
  league?: string | null,
): Map<number, TenableClue> {
  const clues = new Map<number, TenableClue>();
  if (!ids.length) return clues;

  const ph = ids.map(() => "?").join(", ");
  const meta = sqlite.prepare(
    `SELECT id, nationality, COALESCE(custom_position, position) AS position, born, died
     FROM footballers WHERE id IN (${ph})`,
  ).all(...ids) as {
    id: number;
    nationality: string | null;
    position: string | null;
    born: string | null;
    died: string | null;
  }[];

  // Career span and main club from the scraped infobox career.
  const stints = sqlite.prepare(
    `SELECT footballer_id, years, club, COALESCE(apps, 0) AS apps
     FROM career_stints WHERE stint_type = 'senior' AND footballer_id IN (${ph})`,
  ).all(...ids) as { footballer_id: number; years: string; club: string; apps: number }[];

  // Shirt number: Guess the XI line-ups first, then World Cup squads.
  const numbers = sqlite.prepare(
    `SELECT footballer_id, squad_number AS n FROM xi_players
     WHERE squad_number IS NOT NULL AND footballer_id IN (${ph})
     UNION ALL
     SELECT footballer_id, shirt_number AS n FROM world_cup_squad_players
     WHERE shirt_number IS NOT NULL AND footballer_id IN (${ph})`,
  ).all(...ids, ...ids) as { footballer_id: number; n: number }[];

  // Crest for the club they played most for, so the hint can show a badge.
  const clubCrest = sqlite.prepare(
    `SELECT wikipedia_url FROM clubs WHERE LOWER(name) = LOWER(?) LIMIT 1`,
  );

  // Who they were, in the league the question asked about.
  //
  // Read off career_statistics, which is where the board's own numbers come
  // from, so the clue and the ranking beside it cannot disagree about where
  // a player's league appearances were made. Grouped under the alias-folded
  // name for the same reason the rounds are: "Internazionale Milano" and
  // "Inter Milan" are one club, and split in two neither of them wins.
  const leagueClubs = new Map<number, string>();
  if (league) {
    const rows = sqlite.prepare(
      `SELECT cs.footballer_id AS fid,
              normalize_club_alias(REPLACE(REPLACE(cs.club, '→ ', ''), ' (loan)', '')) AS club,
              SUM(COALESCE(cs.league_apps, 0)) AS apps
       FROM career_statistics cs
       WHERE COALESCE(cs.league, cs.division) = ?
         AND cs.club IS NOT NULL
         AND cs.footballer_id IN (${ph})
       GROUP BY 1, 2
       ORDER BY apps DESC`,
    ).all(league, ...ids) as { fid: number; club: string; apps: number }[];
    // Sorted by appearances, so the first row seen for a player is their most.
    for (const r of rows) if (!leagueClubs.has(r.fid)) leagueClubs.set(r.fid, r.club);

    // Roughly a quarter of players have no career-statistics table at all —
    // Luis Suárez and four of the ten Chileans among them — and the board
    // ranks those men from their infobox spells instead, with club_seasons
    // saying which league each spell was played in. The clue has to follow
    // the same road or it goes quiet on exactly the players a room is most
    // likely to need help with.
    //
    // club_seasons directly rather than the fuller CLUB_SEASON_LEAGUE the
    // rounds use: this runs on every board load, and the fuller version folds
    // the whole career-statistics table to infer the seasons an article does
    // not cover. A spell is credited if the club was in the league for any
    // season of it, which is looser than the rounds' unanimity rule — the
    // rounds are deciding a NUMBER and must not guess, and this is deciding
    // which badge to show.
    const missing = ids.filter((id) => !leagueClubs.has(id));
    if (missing.length) {
      const mph = missing.map(() => "?").join(", ");
      const fallback = sqlite.prepare(
        `SELECT st.footballer_id AS fid,
                normalize_club_alias(REPLACE(REPLACE(st.club, '→ ', ''), ' (loan)', '')) AS club,
                MAX(COALESCE(st.apps, 0)) AS apps
         FROM career_stints st
         JOIN club_seasons cs
           ON cs.club = REPLACE(REPLACE(st.club, '→ ', ''), ' (loan)', '')
          AND cs.league = ?
          AND cs.season_year BETWEEN CAST(SUBSTR(st.years, 1, 4) AS INTEGER)
                                 AND MAX(CAST(SUBSTR(st.years, -4) AS INTEGER) - 1,
                                         CAST(SUBSTR(st.years, 1, 4) AS INTEGER))
         WHERE st.stint_type = 'senior' AND st.footballer_id IN (${mph})
         GROUP BY 1, 2
         ORDER BY apps DESC`,
      ).all(league, ...missing) as { fid: number; club: string; apps: number }[];
      for (const r of fallback) if (!leagueClubs.has(r.fid)) leagueClubs.set(r.fid, r.club);
    }
  }

  for (const m of meta) {
    const mine = stints.filter((s) => s.footballer_id === m.id);
    const years = mine.flatMap((s) => (s.years.match(/\d{4}/g) ?? []).map(Number));
    // An infobox writes an unfinished spell "2020–", with nothing after the
    // dash, and that open end is the only thing on file that says a player
    // has not retired. Without it the span closed on the year they joined
    // their CURRENT club: Patrik Schick, at Leverkusen since 2020 and still
    // scoring, read "2014–2020", which is a clue about a career that ended.
    const stillPlaying = mine.some((s) => /\d{4}\s*[–—-]\s*$/.test(s.years));
    const main = mine.slice().sort((a, b) => b.apps - a.apps)[0];
    const num = numbers.find((n) => n.footballer_id === m.id);
    const careerClub = main ? main.club.replace(/^→ /, "").replace(/ \(loan\)$/, "") : null;
    // On a league board the league's club or nothing; everywhere else, the
    // club of the career. See the note on this function.
    const club = league ? (leagueClubs.get(m.id) ?? null) : careerClub;
    const crest = club
      ? (clubCrest.get(normalizeClubAlias(club)) as { wikipedia_url: string | null } | undefined)
      : undefined;
    clues.set(m.id, {
      nationality: m.nationality,
      position: m.position,
      years: years.length
        ? stillPlaying
          ? `${Math.min(...years)}–`
          : `${Math.min(...years)}–${Math.max(...years)}`
        : null,
      club,
      clubWikiUrl: crest?.wikipedia_url ?? null,
      squadNumber: num?.n ?? null,
      // Dead or alive, never both, and nothing when the death date is too
      // vague to subtract from.
      age: m.died ? null : ageOn(m.born),
      ageAtDeath: m.died ? ageAtDeathOf(m.born, m.died) : null,
    });
  }
  return clues;
}
