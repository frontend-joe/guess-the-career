import * as cheerio from "cheerio";
import type { CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";

/**
 * Who we are, every time we ask Wikipedia for anything.
 *
 * Wikimedia's User-Agent policy asks for a tool name, a version and a way to
 * reach a human, and clients that give a bare token are the first to be
 * throttled or refused. Ours was `GuessTheCareer-Admin/1.0` — no contact at
 * all — written out by hand in twenty-two files, which also meant a lookup
 * fired from the game and a lookup fired from the admin introduced
 * themselves as different programs.
 *
 * Why it matters beyond manners: the article fetch and the search endpoint
 * have very different limits, and a game generating a burst of lookups
 * leans on the one that is throttled hardest. Two correct answers were lost
 * in an evening to lookups that failed silently while the same articles
 * scraped on demand without complaint — exactly the shape a throttled search
 * takes. A compliant agent is not a proof against that, but an
 * unidentifiable one is an invitation to it.
 *
 * The URL is the project's public web client, which is a place a Wikimedia
 * admin can look us up. Never a personal address.
 */
export const WIKI_USER_AGENT =
  "GuessTheCareer/1.0 (https://guess-the-career.netlify.app)";

/** The same thing, ready to hand to fetch(). */
export const WIKI_HEADERS = { "User-Agent": WIKI_USER_AGENT };

/**
 * The article a link points at, as an absolute en.wikipedia.org URL.
 *
 * Every caller used to test `href.startsWith("/wiki/")` inline, which was the
 * shape the old PHP parser emitted and is no longer the only one. Wikipedia
 * now serves Parsoid HTML on plenty of articles, and Parsoid writes the href
 * out in full — `https://en.wikipedia.org/wiki/FC_Twente`, with a
 * `rel="mw:WikiLink"` beside it — or relative to the page as `./FC_Twente`.
 * Neither begins with `/wiki/`, so every one of those tests quietly answered
 * "not an article" and threw the link away.
 *
 * What that cost is a chain rather than a missing field: career_stints
 * stopped recording club_wikipedia_url, so rebuildClubs — which reads the
 * link straight out of those stints — left clubs.wikipedia_url null for all
 * but 17 of 3,575 clubs, so selectClubSeasonTargets (which requires one) had
 * almost nothing to offer, so club_seasons was never filled for most of the
 * game's clubs. The league fallback that depends on club_seasons then has
 * nothing to resolve a spell against. Bayer Leverkusen, 1. FC Köln, Wolfsburg,
 * Hertha and Hoffenheim all sat at zero seasons because of a string prefix.
 *
 * Returns null for anything that is not an article: an external link, an
 * anchor, a red link with an action query, or a namespaced page.
 */
export function wikiArticleUrl(href: string | null | undefined): string | null {
  if (!href) return null;

  let title: string | null = null;
  if (href.startsWith("/wiki/")) title = href.slice("/wiki/".length);
  else if (href.startsWith("./")) title = href.slice("./".length);
  else {
    // Absolute, in any of the spellings Parsoid and the odd hand-written link
    // use. Only en.wikipedia.org — a link to another project is a different
    // article about a different thing as far as everything downstream knows.
    const m = /^(?:https?:)?\/\/en\.wikipedia\.org\/wiki\/(.+)$/.exec(href);
    if (m) title = m[1];
  }
  if (!title) return null;

  // A red link carries its target in a query string and the path is
  // index.php; a fragment is a jump within the page, not a different article.
  if (title.startsWith("#") || title.includes("?")) return null;
  const clean = title.split("#")[0];
  if (!clean) return null;

  return `https://en.wikipedia.org/wiki/${clean}`;
}

/**
 * Whether a link points at an ordinary article, as opposed to a File:,
 * Category: or Help: page.
 *
 * Kept apart from wikiArticleUrl because the colon test cannot be applied to
 * the href any more: an absolute URL has one in "https:" before the title is
 * even reached, so the old inline `!href.includes(":")` would now reject
 * every link it was meant to accept.
 */
export function isWikiArticleHref(href: string | null | undefined): boolean {
  const url = wikiArticleUrl(href);
  if (!url) return false;
  return !url.slice("https://en.wikipedia.org/wiki/".length).includes(":");
}

export const CLUB_ALIASES: Record<string, string> = {
  // West Bromwich Albion
  "West Brom": "West Bromwich Albion",
  "West Bromwich": "West Bromwich Albion",
  WBA: "West Bromwich Albion",
  // Common short names
  Tottenham: "Tottenham Hotspur",
  Spurs: "Tottenham Hotspur",
  "West Ham": "West Ham United",
  Wolves: "Wolverhampton Wanderers",
  QPR: "Queens Park Rangers",
  PSG: "Paris Saint-Germain",
  // Inter Milan. "Internazionale Milano" is the one the career tables actually
  // use — Dario Šimić's four seasons there were written that way, and with
  // every other spelling mapped and that one missed, ninety-four appearances
  // sat outside every Inter round there has ever been.
  Internazionale: "Inter Milan",
  Inter: "Inter Milan",
  "Internazionale Milano": "Inter Milan",
  "FC Internazionale": "Inter Milan",
  "FC Internazionale Milano": "Inter Milan",
  // Deportivo. Both spellings carry a Liga career — fourteen players under one
  // and nineteen under the other — and neither the alias map nor the clubs
  // table knew they were the same place, so each had half a board.
  Deportivo: "Deportivo La Coruña",
  "Deportivo A Coruña": "Deportivo La Coruña",
  "Deportivo la Coruña": "Deportivo La Coruña",
  "RC Deportivo": "Deportivo La Coruña",
  "RC Deportivo de La Coruña": "Deportivo La Coruña",
  // INF Clairefontaine. France's national academy, written both ways by the
  // infoboxes that bother to name it at all — Henry's says "INF
  // Clairefontaine", Anelka's says "Clairefontaine" — and nothing else in the
  // data is called either, so folding them is safe and splitting them loses
  // the round.
  "INF Clairefontaine": "Clairefontaine",
  "Clairefontaine (INF)": "Clairefontaine",
  // AC Milan
  "A.C. Milan": "AC Milan",
  Milan: "AC Milan",
  // Real Zaragoza
  Zaragoza: "Real Zaragoza",
  // Real Betis
  Betis: "Real Betis",
  // Mallorca
  "Real Mallorca": "Mallorca",
  // Oviedo
  "Real Oviedo": "Oviedo",
  // Monaco
  "AS Monaco": "Monaco",
  "AS Monaco FC": "Monaco",
  // PSV
  "PSV Eindhoven": "PSV",
  // Dortmund
  "Borussia Dortmund": "Dortmund",
  // Lazio
  "S.S. Lazio": "Lazio",
  "SS Lazio": "Lazio",
  // Hamburger SV
  Hamburg: "Hamburger SV",
  "HSV": "Hamburger SV",
  "Hamburger SV Hamburg": "Hamburger SV",
  // Celta Vigo
  Celta: "Celta Vigo",
  "Celta de Vigo": "Celta Vigo",
  "RC Celta": "Celta Vigo",
  "RC Celta de Vigo": "Celta Vigo",
  // Atletico Madrid (drop the accent + consolidate variants)
  "Atlético Madrid": "Atletico Madrid",
  "Atlético de Madrid": "Atletico Madrid",
  "Atletico de Madrid": "Atletico Madrid",
  "Club Atlético de Madrid": "Atletico Madrid",
  "Atlético Madrid B": "Atletico Madrid B",
};

export const FOOTBALLING_NATIONS = new Set([
  "Brazil",
  "Argentina",
  "France",
  "Germany",
  "Italy",
  "England",
  "Spain",
  "Portugal",
  "Netherlands",
  "Belgium",
  "Croatia",
  "Uruguay",
  "Colombia",
  "Chile",
  "Peru",
  "Ecuador",
  "Paraguay",
  "Bolivia",
  "Venezuela",
  "Mexico",
  "United States",
  "Canada",
  "Costa Rica",
  "Panama",
  "Honduras",
  "El Salvador",
  "Guatemala",
  "Jamaica",
  "Cuba",
  "Haiti",
  "Dominican Republic",
  "Morocco",
  "Algeria",
  "Tunisia",
  "Egypt",
  "Nigeria",
  "Senegal",
  "Ghana",
  "Ivory Coast",
  "Cameroon",
  "South Africa",
  "Kenya",
  "Ethiopia",
  "DR Congo",
  "Angola",
  "Mali",
  "Burkina Faso",
  "Uganda",
  "Zambia",
  "Zimbabwe",
  "Liberia",
  "Réunion",
  "Australia",
  "New Zealand",
  "Japan",
  "South Korea",
  "China",
  "India",
  "Indonesia",
  "Thailand",
  "Vietnam",
  "Malaysia",
  "Saudi Arabia",
  "Qatar",
  "United Arab Emirates",
  "Iran",
  "Iraq",
  "Turkey",
  "Israel",
  "Jordan",
  "Lebanon",
  "Syria",
  "Russia",
  "Ukraine",
  "Poland",
  "Czech Republic",
  "Slovakia",
  "Austria",
  "Switzerland",
  "Sweden",
  "Norway",
  "Denmark",
  "Finland",
  "Iceland",
  "Serbia",
  "Bosnia and Herzegovina",
  "Montenegro",
  "Albania",
  "Greece",
  "Romania",
  "Bulgaria",
  "Hungary",
  "Slovenia",
  "North Macedonia",
  "Ireland",
  "Scotland",
  "Wales",
  "Northern Ireland",
  "Republic of Ireland",
  "Luxembourg",
  "Estonia",
  "Latvia",
  "Lithuania",
  "Belarus",
  "Kazakhstan",
  "Uzbekistan",
  "Georgia",
  "Armenia",
  "Azerbaijan",
  "West Germany",
  "East Germany",
  "Yugoslavia",
  "SFR Yugoslavia",
  "FR Yugoslavia",
  "Serbia and Montenegro",
  "Czechoslovakia",
  "Soviet Union",
  "USSR",
  "CIS",
  // Smaller FIFA member nations (so international caps for them aren't ignored,
  // which previously left players defaulting to their birthplace country).
  // Europe
  "Malta", "Cyprus", "Moldova", "Andorra", "San Marino", "Liechtenstein",
  "Faroe Islands", "Gibraltar", "Kosovo",
  // CONCACAF / Caribbean
  "Trinidad and Tobago", "Curaçao", "Antigua and Barbuda", "Barbados", "Bermuda",
  "Grenada", "Saint Kitts and Nevis", "Saint Lucia", "Saint Vincent and the Grenadines",
  "Cayman Islands", "Montserrat", "Guyana", "Suriname", "Dominica", "Aruba",
  "Belize", "Nicaragua", "Bahamas", "Turks and Caicos Islands",
  "British Virgin Islands", "U.S. Virgin Islands", "Anguilla", "Puerto Rico",
  // Africa
  "Tanzania", "Mozambique", "Namibia", "Botswana", "Malawi", "Madagascar",
  "Gabon", "Congo", "Togo", "Benin", "Guinea", "Guinea-Bissau", "Sierra Leone",
  "Gambia", "Cape Verde", "Equatorial Guinea", "Central African Republic",
  "Chad", "Niger", "Mauritania", "Sudan", "South Sudan", "Burundi", "Rwanda",
  "Lesotho", "Eswatini", "Comoros", "Seychelles", "São Tomé and Príncipe",
  "Djibouti", "Eritrea", "Somalia", "Libya", "Mauritius",
  // Asia
  "Philippines", "Hong Kong", "Singapore", "Myanmar", "Cambodia", "Laos",
  "Brunei", "Bangladesh", "Pakistan", "Sri Lanka", "Nepal", "Maldives", "Bhutan",
  "Mongolia", "North Korea", "Chinese Taipei", "Macau", "Guam", "Bahrain",
  "Kuwait", "Oman", "Yemen", "Palestine", "Tajikistan", "Kyrgyzstan",
  "Turkmenistan", "Afghanistan",
  // Oceania
  "Fiji", "Papua New Guinea", "New Caledonia", "Tahiti", "Solomon Islands",
  "Vanuatu", "Samoa", "American Samoa", "Tonga", "Cook Islands",
]);

const COUNTRY_NORMALIZE: Record<string, string> = {
  "Republic of Ireland": "Ireland",
  "West Germany": "Germany",
  "East Germany": "Germany",
  "SFR Yugoslavia": "Yugoslavia",
  "FR Yugoslavia": "Yugoslavia",
};

export interface ScrapeResult {
  name: string;
  wikipedia_url: string;
  full_name: string | null;
  birthplace: string | null;
  nationality: string | null;
  position: string | null;
  all_positions: string | null;
  prose_position: string | null;
  style_of_play: string | null;
  born: string | null;
  died: string | null;
  height_cm: number | null;
  photo_url: string | null;
  honors_champions_league: number;
  honors_fa_cup: number;
  honors_league_cup: number;
  honors_club_world_cup: number;
  honors_world_cup: number;
  honors_euros: number;
  honors_copa_america: number;
  honors_ballon_dor: number;
  honors_world_player: number;
  honors_premier_league: number;
  honors_bundesliga: number;
  honors_la_liga: number;
  honors_serie_a: number;
  stints: {
    sort_order: number;
    years: string;
    club: string;
    club_wikipedia_url: string | null;
    apps: number | null;
    goals: number | null;
    stint_type: "senior" | "international" | "youth";
  }[];
  league_stats: LeagueStatRow[];
  /** What the article is actually about — see classifyPage. */
  page_kind: PageKind;
}

export interface LeagueStatRow {
  sort_order: number;
  club: string;
  club_wikipedia_url: string | null;
  season: string;
  division: string | null;
  league: string | null;
  league_apps: number | null;
  league_goals: number | null;
  total_apps: number | null;
  total_goals: number | null;
}

interface HonoursData {
  honors_champions_league: number;
  honors_fa_cup: number;
  honors_league_cup: number;
  honors_club_world_cup: number;
  honors_world_cup: number;
  honors_euros: number;
  honors_copa_america: number;
  honors_ballon_dor: number;
  honors_world_player: number;
  honors_premier_league: number;
  honors_bundesliga: number;
  honors_la_liga: number;
  honors_serie_a: number;
}

/**
 * Exact-match patterns for the text BEFORE the colon in an honours list item.
 * Each nameRegex must match the full namepart (anchored ^ … $) so that entries like
 * "UEFA Champions League top scorer: 2010" or "UEFA European Championship Team of
 * the Tournament: 1996" never accidentally match.
 */
const HONOUR_PATTERNS: Array<{ nameRegex: RegExp; field: keyof HonoursData }> = [
  {
    // "UEFA Champions League" | "Champions League" | "European Cup" (pre-1992 name)
    nameRegex: /^(?:UEFA )?Champions League$|^European Cup$/i,
    field: 'honors_champions_league',
  },
  {
    nameRegex: /^(?:The )?FA Cup$/i,
    field: 'honors_fa_cup',
  },
  {
    // All the League Cup sponsor-name variants
    nameRegex: /^(?:EFL|Carabao|League|Rumbelows|Milk|Worthington|Capital One|Football League|Littlewoods|Coca-Cola|Carling) Cup$/i,
    field: 'honors_league_cup',
  },
  {
    nameRegex: /^(?:FIFA )?Club World Cup$|^Intercontinental Cup$|^(?:FIFA )?Club World Championship$/i,
    field: 'honors_club_world_cup',
  },
  {
    nameRegex: /^(?:FIFA )?World Cup$/i,
    field: 'honors_world_cup',
  },
  {
    // "UEFA European Championship" | "European Championship" | historical "European Nations Cup"
    nameRegex: /^UEFA European Championship$|^European Championship$|^European Nations Cup$/i,
    field: 'honors_euros',
  },
  {
    nameRegex: /^Copa Am[eé]rica$/i,
    field: 'honors_copa_america',
  },
  {
    nameRegex: /^Ballon d.Or$/i,
    field: 'honors_ballon_dor',
  },
  {
    // Pre-2016: "FIFA World Player of the Year" | Post-2016: "The Best FIFA Men's Player"
    nameRegex: /^FIFA World Player of the Year$|^(?:The )?Best FIFA Men.s Player$|^FIFA Best Men.s Player$/i,
    field: 'honors_world_player',
  },
  // The four league titles. Each is written one way on every article that
  // holds one, and the anchors are what keep the awards named after the same
  // league out: "Bundesliga Player of the Month", "Serie A Team of the Year"
  // and "La Liga top assist provider" are all longer than the name itself.
  {
    // Only the Premier League era. England's pre-1992 champions are written
    // "Football League First Division", and a bare "First Division" is a
    // Scottish second tier as often as an English title, so neither counts:
    // a 1967 medal under a board titled "the Premier League" would be a lie.
    nameRegex: /^Premier League$/i,
    field: 'honors_premier_league',
  },
  {
    // Austria's is written "Austrian Bundesliga", so the anchors do the work.
    nameRegex: /^Bundesliga$/i,
    field: 'honors_bundesliga',
  },
  {
    // "Primera Division" is deliberately absent: Argentina, Chile, Uruguay and
    // Peru all have one, and the subheading that would tell them apart is
    // thrown away before this runs.
    nameRegex: /^La Liga$/i,
    field: 'honors_la_liga',
  },
  {
    // Brazil's is "Serie A" with an accent, which this does not match.
    nameRegex: /^Serie A$/i,
    field: 'honors_serie_a',
  },
]

/**
 * The words that end the wins and start the also-rans.
 *
 * Wikipedia writes both in one line — "FA Cup: 2001-02, 2002-03; runner-up:
 * 2000-01" — so this is where a win list stops, whether it is being counted
 * (countHonourWins truncates here) or being recognised at all (a NAMEPART
 * holding one of these is a line about losing, and names no trophy won).
 *
 * The medals are here for the second job more than the first: "FIFA Club
 * World Cup Silver Ball" is an individual award whose namepart would
 * otherwise have to be excluded by hand.
 *
 * So is being nominated. Joe Cole's line is "Ballon d'Or: Nominated: 2006" —
 * the award's own name, a second colon, and a year that is not a win — and it
 * gave him a Ballon d'Or. A word that only ever introduces an also-ran is
 * safe to stop at wherever it appears.
 */
const NON_WIN_RE =
  /\b(?:runner[–\-]?\s*up|runners[–\-]?\s*up|second place|third place|fourth place|[234](?:nd|rd|th) place|bronze|silver|nominated|nominee|nominees|shortlist(?:ed)?)\b/i;

/** Count wins from a single honours list-item string (after citations stripped). */
function countHonourWins(text: string): number {
  // ×N notation: "Ballon d'Or (×7)" or "×3"
  const timesMatch = text.match(/[×x](\d+)/u)
  if (timesMatch) return parseInt(timesMatch[1], 10)

  // Count year / season tokens after the colon.
  // Handles en-dash (1999–2000), hyphen (1999-2000), and forward slash (1999/2000)
  // as a single season so "FA Cup: 1999/2000" counts as 1, not 2.
  const afterColon = text.includes(':') ? text.split(':').slice(1).join(':') : text

  // Some entries mix win years with non-win years in the same item, e.g.:
  //   "FIFA World Cup: 2014, third place: 2006, 2010"
  // Truncate at the first non-win clause so only the win years are counted.
  const nonWinIdx = afterColon.search(NON_WIN_RE)
  const countable = nonWinIdx >= 0 ? afterColon.slice(0, nonWinIdx) : afterColon

  // Only count year tokens that are NOT immediately followed by a parenthetical annotation.
  // e.g. "1994 (8th)" and "1995 (3rd)" are non-wins; bare "2005" or "2004, 2005" are wins.
  const tokens = countable.match(/\b\d{4}(?:[–\-\/]\d{2,4})?\b(?!\s*\()/g)
  return tokens ? tokens.length : 0
}

/**
 * Scrape the "Honours" section from a Wikipedia footballer page.
 * Walks sibling elements after the #Honours heading, collects all <li> items,
 * and matches them against known trophy patterns.
 */
export function scrapeHonours($: CheerioAPI): HonoursData {
  const data: HonoursData = {
    honors_champions_league: 0,
    honors_fa_cup: 0,
    honors_league_cup: 0,
    honors_club_world_cup: 0,
    honors_world_cup: 0,
    honors_euros: 0,
    honors_copa_america: 0,
    honors_ballon_dor: 0,
    honors_world_player: 0,
    honors_premier_league: 0,
    honors_bundesliga: 0,
    honors_la_liga: 0,
    honors_serie_a: 0,
  }

  // Find the Honours / Honors heading (handles both old <h2><span id> and new <div.mw-heading><h2 id> formats)
  const heading = $('#Honours, #Honors').first()
  if (!heading.length) return data

  const headingEl = heading.is('h1,h2,h3,h4,h5,h6') ? heading : heading.closest('h1,h2,h3,h4,h5,h6')
  if (!headingEl.length) return data

  const container =
    headingEl.parent().is('div') && (headingEl.parent().attr('class') ?? '').includes('mw-heading')
      ? headingEl.parent()
      : headingEl

  // Collect all <li> text until the next top-level section (<h2> or mw-heading2)
  container.nextAll().each((_i, sib) => {
    const s = $(sib)
    const cls = s.attr('class') ?? ''

    // Stop at a new <h2>-level section
    if (cls.includes('mw-heading2')) return false
    if (s.is('h1,h2')) return false

    s.find('li').each((_j, li) => {
      // Skip parent <li> items that contain nested <ul>/<ol> — their text() would
      // recursively include all child entries, causing double-counting.
      // Only process leaf list items (those with no nested lists).
      if ($(li).find('ul, ol').length > 0) return

      const text = stripCitations($(li).text().trim())
      if (!text) return

      // ── Pre-loop exclusions ───────────────────────────────────────────────────

      // Skip youth / age-group international honours (U15–U23)
      //    e.g. "UEFA European Under-21 Championship: 1994", "FIFA U-20 World Cup: 2003"
      if (/\bU\s*-?\s*1[5-9]\b|\bU\s*-?\s*2[0-3]\b|\bUnder[- ]?1[5-9]\b|\bUnder[- ]?2[0-3]\b/i.test(text)) return

      // ── Exact namepart matching ───────────────────────────────────────────────
      // Only match against the text BEFORE the colon (the trophy/award name itself).
      // This ensures "UEFA Champions League top scorer: 2010" never matches the
      // Champions League pattern — the namepart "UEFA Champions League top scorer"
      // doesn't satisfy ^UEFA Champions League$ anchored to the end.
      if (!text.includes(':')) return  // all valid trophy entries have a colon

      const namepart = text.split(':')[0].trim()
      if (!namepart) return

      // A line about losing names no trophy won — "UEFA Champions League
      // runner-up: 2005-06", "FIFA Club World Cup Silver Ball: 2013".
      //
      // Read off the NAMEPART, which is the whole fix. Testing the whole line
      // threw away every win that shares a line with a runner-up, and
      // Wikipedia writes them that way constantly: "UEFA Champions League:
      // 1994-95; runner-up: 1995-96" is Nwankwo Kanu's European Cup, dropped
      // in full, and "FA Cup: 2001-02, 2002-03; runner-up: 2000-01" is both
      // of Kanu's and both of Thierry Henry's. Kanu had no honours at all on
      // record and was not an answer to "Arsenal players who have won the
      // Champions League", which he won with Ajax in 1995.
      //
      // Nothing is lost by moving it: the years after the colon are already
      // truncated at the same words by countHonourWins, so a runner-up year
      // has never been countable. See NON_WIN_RE.
      if (NON_WIN_RE.test(namepart)) return

      // "Ballon d'Or: 1996 (26th place)" names the award and the line is a
      // placing, not a win. The year itself is annotated, which is what the
      // counter reads: a bare year is a win, a year with a bracket after it
      // is not, and a line of nothing but those counts zero.

      // A competition that was renamed is written as both names at once —
      // "Football League Cup/EFL Cup", "Intercontinental Cup/FIFA Club World
      // Cup" — and the patterns are anchored, so the pair matched neither
      // half. Eden Hazard's 2015 League Cup went that way, which left him off
      // "Real Madrid players who have won the League Cup".
      //
      // Each half is tried and the first match wins, counted ONCE: the slash
      // is two names for one trophy, not two trophies.
      const names = namepart.split('/').map((n) => n.trim()).filter(Boolean)
      for (const { nameRegex, field } of HONOUR_PATTERNS) {
        if (names.some((n) => nameRegex.test(n))) {
          data[field] += countHonourWins(text)
          return  // each <li> matches at most one category
        }
      }
    })
  })

  return data
}

// ── Footballing-families detection ──────────────────────────────────────────
// Scan a player's Wikipedia bio for relatives who are footballers. The reliable
// signal is prose: a relationship word near a linked person, with football
// context and no other-sport words in the surrounding clause.
export interface FamilyLink {
  name: string;
  wikipedia_url: string;
  relationship: string;
}

const RELATION_RE =
  /\b(half-brothers?|step-?brothers?|step-?sisters?|brothers?|sisters?|fathers?|mothers?|sons?|daughters?|cousins?|uncles?|aunts?|nephews?|nieces?|twins?|siblings?|grandfathers?|grandmothers?|grandsons?|granddaughters?|grandad|dad)\b/i;
const FOOTBALL_CTX_RE =
  /\b(footballer|footballing|football|midfielder|defender|striker|forward|goalkeeper|winger|caps?|players?|plays? for|played for|signed for|plays? as|professional football)\b/i;
const OTHER_SPORT_RE =
  /\b(netball|cricket|cricketer|rugby|basketball|baseball|ice hockey|field hockey|hockey|tennis|golf|golfer|boxing|boxer|athletics|sprinter|swimmer|swimming|volleyball|handball|gaelic|darts|snooker|nfl|american football)\b/i;
// Reject links that are clubs / competitions / positions / teams rather than people.
const NON_PERSON_TITLE_RE =
  /^(Category|File|Template|Help|Portal|Wikipedia|List_of|FC_)|F\.?C\.?$|A\.?F\.?C\.?$|national_football_team|national_team|Football_(League|Association|Club)|_F\.?C\.?|_Cup|_League|_Division|Premier_League|UEFA|FIFA|Olympic|Championship|Stadium|Trophy|Serie_|La_Liga|Bundesliga|Ligue_|_Youth|Academy|midfielder|defender|striker|forward|goalkeeper|winger/i;
const NON_PERSON_TEXT_RE =
  /\b(division|league|team|club|academy|sector|midfielder|defender|striker|forward|goalkeeper|winger|national|women|youth|cup|reserves?|under-?\d+|u\d+|fc|cf|sc|afc|bsc|bk|if|sv|driver|worker|businessman|coach|manager|i{2,3})\b/i;

export async function scrapeFamilyLinks(url: string): Promise<FamilyLink[]> {
  if (!url.includes("wikipedia.org/wiki/")) {
    throw new Error("URL must be a Wikipedia article URL");
  }
  const res = await fetch(url, {
    headers: { "User-Agent": WIKI_USER_AGENT },
  });
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`);
  const $ = cheerio.load(await res.text());
  const selfTitle = decodeURIComponent((url.split("/wiki/")[1] ?? "").split("#")[0]);
  const found = new Map<string, FamilyLink>();

  $("div.mw-parser-output > p, div.mw-parser-output li").each((_, el) => {
    const block = $(el);
    if (block.closest(".reflist, .references, table, .navbox").length) return;
    const blockText = stripCitations(block.text().replace(/\s+/g, " "));
    if (!RELATION_RE.test(blockText)) return;

    block.find('a[href^="/wiki/"]').each((__, a) => {
      const href = $(a).attr("href") ?? "";
      const title = href.slice("/wiki/".length).split("#")[0].split("?")[0];
      if (!title || title.includes(":")) return;
      if (NON_PERSON_TITLE_RE.test(title)) return;
      if (title === selfTitle) return;
      const linkText = $(a).text().trim();
      // Require a person-like name (two words), not a club/position/competition.
      if (!linkText.includes(" ") || linkText.length < 4) return;
      if (NON_PERSON_TEXT_RE.test(linkText)) return;

      const idx = blockText.indexOf(linkText);
      if (idx < 0) return;
      // The relationship word must sit just before the name (e.g. "brother of
      // [[Name]]", "son of former footballer [[Name]]"), to tie the relation to
      // this person and avoid distant matches (teammates, etc.).
      const before = blockText.slice(Math.max(0, idx - 80), idx);
      const relMatches = [...before.matchAll(new RegExp(RELATION_RE.source, "gi"))];
      if (relMatches.length === 0) return;
      // Football context + no other sport in the wider clause.
      const win = blockText.slice(Math.max(0, idx - 130), idx + linkText.length + 80);
      if (!FOOTBALL_CTX_RE.test(win)) return;
      if (OTHER_SPORT_RE.test(win)) return;

      const relationship = relMatches.at(-1)![1].toLowerCase().replace(/s$/, "");
      const wikipedia_url = `https://en.wikipedia.org/wiki/${title}`;
      if (!found.has(wikipedia_url)) {
        found.set(wikipedia_url, { name: stripCitations(linkText), wikipedia_url, relationship });
      }
    });
  });

  return [...found.values()];
}


/**
 * What a Wikipedia article is actually about.
 *
 * A title containing a player's name is often not a person: searching "Puskas"
 * returns "Puskás Akadémia FC" and "Ferenc Puskás Stadium" before the player.
 * Those pages scrape without error — every player field is simply absent — so
 * "it didn't throw" can't be the test for whether we may import someone.
 *
 * Decided positively from the infobox labels, which differ sharply by subject
 * (a club has Founded/Ground/Capacity, a venue has Capacity/Opened, a person
 * has Date of birth/Position), with the article's categories as a second
 * opinion. Returns "unknown" when nothing matches, so an unusual player page
 * isn't rejected for lacking a tidy infobox — the caller still applies its own
 * is-this-a-person test.
 */
export type PageKind = "player" | "club" | "venue" | "competition" | "unknown";

function classifyPage($: CheerioAPI): PageKind {
  const labels = $("table.infobox th.infobox-label")
    .map((_, e) => $(e).text().trim().toLowerCase())
    .get();
  const has = (...wanted: string[]) => wanted.some((w) => labels.includes(w));

  // A person's page is the only one of these with a date of birth.
  if (has("date of birth", "born")) return "player";

  // Club first, but only on labels a ground never carries. A club's infobox
  // embeds its stadium's details (Real Madrid lists Capacity and Opened), and
  // a ground lists an Owner (Old Trafford's is Manchester United), so the
  // shared labels can't separate them — Founded and Short name can.
  if (has("founded", "short name", "head coach", "chairman", "president", "ground")) return "club";
  if (has("opened", "record attendance", "field size", "broke ground", "built", "former names")) {
    return "venue";
  }
  if (has("organising body", "number of teams", "most championships", "current champions")) {
    return "competition";
  }

  const cats = $("#mw-normal-catlinks li a")
    .map((_, e) => $(e).text().trim().toLowerCase())
    .get()
    .join(" | ");
  if (/\b(births|footballers|managers)\b/.test(cats)) return "player";
  if (/football (clubs|academies)|clubs established/.test(cats)) return "club";
  if (/venues|stadiums|stadia|grounds/.test(cats)) return "venue";
  if (/football leagues|competitions|seasons/.test(cats)) return "competition";

  return "unknown";
}

// States that stopped existing. A player who went on to turn out for the
// country that replaced one belongs to the replacement: forty-three caps for
// Czechoslovakia do not outrank six for the Czech Republic, because by then
// there was no Czechoslovakia left to play for. A player who only ever played
// for the defunct state keeps it — a nationality is whatever the infobox said
// at the time, which is the same rule continents.ts files Yugoslavia and Zaire
// under. East and West Germany are absent because COUNTRY_NORMALIZE already
// folds both into Germany.
const DISSOLVED_NATIONS = new Set([
  "Czechoslovakia",
  "Soviet Union",
  "USSR",
  "Yugoslavia",
  "Serbia and Montenegro",
]);

// Which country a player belongs to, read off their international career.
//
// Senior caps only, most of them wins, ties to the last one listed — and a
// country that still exists beats one that does not.
//
// This took the last row outright, to handle players who switched allegiance.
// For a switcher that is right, but the infobox writes a guest appearance
// exactly like a spell: Michel Platini turned out once for Kuwait in a 1988
// friendly, a year after retiring, and that one novelty cap outranked
// seventy-two for France, putting 147 Juventus appearances at rank 3 of
// "Asian Serie A players". Caps tell the two apart.
//
// Senior only, because youth caps are how a switcher piles up numbers for the
// country they LEFT. Twenty England U21 appearances and then ten for Nigeria
// is a Nigerian, and counting the youth games would have called him English —
// which is the very case the old rule existed to get right.
export function nationalityFromInternationals(
  stints: { club: string; apps: number | null; stint_type: string }[],
): string | null {
  const caps = new Map<string, number>();
  const listed: string[] = [];
  const everySide: { country: string; senior: boolean }[] = [];
  for (const s of stints) {
    if (s.stint_type !== "international") continue;
    const senior = !NOT_THE_SENIOR_SIDE.test(
      stripCitations(s.club).replace(/\s*\([^)]*\)\s*$/, "").trim(),
    );
    // One line can hold a country and the one that replaced it: Nikola Žigić's
    // 57 caps are for "Serbia and Montenegro/Serbia". The last is where he
    // ended up; unread, he fell back to his birthplace and was Yugoslav.
    const raw = s.club
      .split("/")
      .map((part) => extractCountryFromTeam(part.trim()))
      .findLast((c) => c !== null && FOOTBALLING_NATIONS.has(c));
    if (!raw) continue;
    const country = COUNTRY_NORMALIZE[raw] ?? raw;
    everySide.push({ country, senior });
    if (!senior) continue;
    // An unknown apps count is not zero caps — it is a spell we cannot weigh,
    // and discarding it would hand the decision to whichever row happened to
    // have a number. Count it as one so it still registers.
    caps.set(country, (caps.get(country) ?? 0) + (s.apps ?? 1));
    listed.push(country);
  }
  const live = listed.filter((c) => !DISSOLVED_NATIONS.has(c));
  const candidates = live.length > 0 ? live : listed;
  // Walking the rows backwards makes a tie go to the LAST one listed, which is
  // the old rule and still the right answer for somebody mid-switch with the
  // same number of caps either side.
  let best: string | null = null;
  for (let i = candidates.length - 1; i >= 0; i--) {
    if (best === null || (caps.get(candidates[i]) ?? 0) > (caps.get(best) ?? 0)) best = candidates[i];
  }
  // Nobody senior to weigh: the youth shirt is the only allegiance there is.
  //
  // Sol Sidibe was born in Paris and has played England at U17, U18, U19 and
  // U20 and nothing else. With no senior row the caps rule abstains and the
  // birthplace fallback downstream calls him French, which is the one thing
  // the sheet never says. An age-group side is a declared country — a player
  // picks it, and can only be called up having committed to it — so when it
  // is all we have, it is the answer. The last one listed wins, for the same
  // reason a switch does: it is where he is now.
  return switchedAwayTo(everySide, best) ?? best ?? everySide.at(-1)?.country ?? null;
}

/**
 * The country a player has moved to but not yet played senior football for.
 *
 * Brian Madjo played three senior games for Luxembourg in 2025 and has played
 * nothing but England age-group football since. The senior rule above makes
 * him Luxembourgish; Wikipedia's own first line calls him an English
 * footballer, and so does everyone watching him at Aston Villa. The switch is
 * the fact about him, and it is finished in every sense that matters — it is
 * only his age that leaves the senior row unwritten.
 *
 * Two conditions keep this narrow. The country must come after every row for
 * the one the senior rule chose, because an ordinary career is youth first and
 * then the seniors of that same country. And he must never have played senior
 * football for it, which is what stops Michel Platini's single guest cap for
 * Kuwait from reopening: that is a senior row, so it stays with the caps rule
 * that was written to dismiss it.
 */
function switchedAwayTo(
  sides: { country: string; senior: boolean }[],
  best: string | null,
): string | null {
  if (best === null) return null;
  const after = sides.slice(sides.map((s) => s.country).lastIndexOf(best) + 1);
  const moved = after.at(-1)?.country;
  if (!moved || moved === best) return null;
  if (sides.some((s) => s.country === moved && s.senior)) return null;
  return moved;
}

export async function scrapeWikipedia(url: string): Promise<ScrapeResult> {
  if (!url.includes("wikipedia.org/wiki/")) {
    throw new Error("URL must be a Wikipedia article URL");
  }

  // Retry on rate-limit (429/503) with backoff — Wikipedia throttles during a
  // bulk import (e.g. scraping a club's 10 record signings back-to-back).
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(url, {
      headers: { "User-Agent": WIKI_USER_AGENT },
      signal: AbortSignal.timeout(15000), // never hang forever on a slow page
    });
    if (res.ok) break;
    if ((res.status === 429 || res.status === 503) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      continue;
    }
    throw new Error(`Wikipedia returned ${res.status}`);
  }

  const html = await res.text();
  const $ = cheerio.load(html);

  const name = stripCitations(
    $("#firstHeading")
      .text()
      .trim()
      .replace(/\s*\(.*?\)\s*$/, "")
      .trim(),
  );
  if (!name) throw new Error("Could not find footballer name on page");

  const infobox = $("table.infobox.vcard").first();
  if (!infobox.length)
    throw new Error("No infobox found on this Wikipedia page");

  // Extract photo from infobox image row (avoids a separate API call)
  let photo_url: string | null = null;
  const infoboxImg = infobox
    .find("td.infobox-image img, td.infobox-above img")
    .first();
  if (infoboxImg.length) {
    // Wikipedia serves infobox thumbnails from upload.wikimedia.org and (more
    // recently) thumb.wikimedia.org — accept either host.
    const src = infoboxImg.attr("src") ?? "";
    if (/(?:upload|thumb)\.wikimedia\.org/.test(src)) {
      const absolute = src.startsWith("//") ? `https:${src}` : src;
      // Bump thumbnail width to 330px for better quality
      photo_url = absolute.replace(/\/\d+px-/, "/330px-");
    }
  }

  let nationality: string | null = null;
  let position: string | null = null;
  let born: string | null = null;
  let died: string | null = null;
  let height_cm: number | null = null;
  let birthplaceRaw: string | null = null;
  let fullName: string | null = null;

  // Pattern 1: "Representing" header (th.adr) used on many modern footballer
  // pages. The country name lives in .country-name a (link text is just
  // "Brazil", "France", etc.)
  //
  // The word "Representing" is the whole test, not decoration. An infobox
  // that breaks a career into club sections gives each section header the
  // same hCard markup — th.adr, .country-name, the lot — so taking the first
  // th.adr on the page made Chris Löwe a Borussia Dortmund and Antônio da
  // Silva a VfB Stuttgart. Those two then stood on a Dortmund board headed
  // "10 different nationalities" as nationalities of their own.
  const representingTh = infobox
    .find("th.adr")
    .filter((_, th) => /^representing\b/i.test($(th).text().trim()))
    .first();
  if (representingTh.length) {
    const countryLink = representingTh.find(".country-name a").first();
    const text = countryLink.text().trim();
    if (text) nationality = text;
  }

  infobox.find("tr").each((_, row) => {
    // Only look at standard labeled rows (th.infobox-label + td); skip section headers.
    // Scope to DIRECT children: some articles embed the football infobox inside an
    // {{Infobox person}} (e.g. Adam Johnson), so a descendant search would match the
    // outer wrapper row and splat the whole nested table's text into the field.
    const labelEl = $(row).children("th.infobox-label").first();
    if (!labelEl.length) return;
    const label = labelEl.text().trim().toLowerCase();
    const value = $(row).children("td").first();
    if (!value.length) return;

    if (label === "born" || label.includes("date of birth")) {
      born = value.find(".bday").text().trim() || null;

      // Pattern 2a: birthplace in same row as date of birth
      const birthplaceEl = value.find(".birthplace");
      const rawBorn = (birthplaceEl.length ? birthplaceEl : value)
        .text()
        .trim();
      const withoutDate = rawBorn
        .replace(
          /\(\d{4}-\d{2}-\d{2}\)|\d{1,2}\s+\w+\s+\d{4}|\d{4}-\d{2}-\d{2}|\(age\s+\d+\)/g,
          "",
        )
        .trim();
      if (withoutDate.includes(",")) {
        birthplaceRaw = withoutDate;
        if (!nationality) {
          const parts = withoutDate
            .split(",")
            .map((s) => stripCitations(s).trim())
            .filter(Boolean);
          const country = parts[parts.length - 1];
          if (
            country &&
            country.length > 1 &&
            country.length < 60 &&
            !/\d/.test(country)
          ) {
            nationality = country;
          }
        }
      }
    } else if (label === "died" || label.includes("date of death")) {
      died = deathDateIn(value);
    } else if (label === "place of birth" || label.includes("place of birth")) {
      // Pattern 2b: separate "Place of birth" row (e.g. Paolo Poggi, Diego Klimowicz)
      const raw = stripCitations(value.text().trim().replace(/\s+/g, " "));
      birthplaceRaw = raw;
      if (!nationality) {
        const parts = raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const country = parts[parts.length - 1];
        if (
          country &&
          country.length > 1 &&
          country.length < 60 &&
          !/\d/.test(country)
        ) {
          nationality = country;
        }
      }
    } else if (label === "full name" || label === "full names") {
      const raw = stripCitations(value.text().trim().replace(/\s+/g, " "));
      if (raw) fullName = raw;
    } else if (label === "height") {
      const raw = value.text().trim();
      const mMatch = raw.match(/(\d+\.?\d*)\s*m\b/);
      if (mMatch) {
        height_cm = Math.round(parseFloat(mMatch[1]) * 100);
      } else {
        const ftInMatch = raw.match(/(\d+)\s*ft\s*(\d+)\s*in/);
        if (ftInMatch) {
          height_cm = Math.round(
            parseInt(ftInMatch[1]) * 30.48 + parseInt(ftInMatch[2]) * 2.54,
          );
        }
      }
    } else if (label.includes("position") && position === null) {
      // Take the FIRST "Position" row only. Some articles embed a second sport's
      // infobox (e.g. Clive Allen also has an American-football "Placekicker"
      // row) — the football position comes first, so keep it.
      // Position uses a Wikipedia hlist — collect <li> items and join them
      const items: string[] = [];
      value.find("li").each((_, li) => {
        const text = stripCitations($(li).text().trim());
        if (text) items.push(text);
      });
      position =
        items.length > 0
          ? items.join(", ")
          : stripCitations(value.text().trim().replace(/\s+/g, " ")) || null;
    } else if (
      // Pattern 3: explicit Nationality / Nationalities / Country of birth row
      label === "nationality" ||
      label === "nationalities" ||
      label.includes("country of birth") ||
      label.includes("country of citizenship")
    ) {
      // Prefer link text (excludes flag icon img titles); join multiple nationalities
      const links: string[] = [];
      value.find("a").each((_, a) => {
        if (!$(a).closest(".flagicon").length) {
          const text = $(a).text().trim();
          if (text) links.push(text);
        }
      });
      const text = links.join(", ") || value.text().trim().replace(/\s+/g, " ");
      if (text) nationality = text;
    }
  });

  const stints: ScrapeResult["stints"] = [];
  let currentSection: "senior" | "international" | "youth" | null = null;
  let sortOrder = 0;

  infobox.find("tr").each((_, row) => {
    const header = $(row).children("th.infobox-header");
    if (header.length) {
      const headerText = header.text().trim().toLowerCase();
      if (headerText.includes("senior career")) {
        currentSection = "senior";
      } else if (headerText.includes("youth career")) {
        // Kept apart from the senior career, and never mixed into it: every
        // round in the game derives a club's players from senior stints, and
        // a boy who spent two years in an academy and left did not play for
        // that club. It is on the card because it is the part of a career
        // people argue about — half of "where did he come through?" is a
        // youth row — and nowhere else.
        currentSection = "youth";
      } else if (
        headerText.includes("international career") ||
        headerText.includes("national team")
      ) {
        currentSection = "international";
      } else {
        currentSection = null;
      }
      return;
    }

    // A career section runs until the next header — but Wikipedia ends one
    // with a sub-infobox instead, whose own title is a subheader rather than
    // a header. Richard Rufus's page follows his international career with a
    // "Criminal information" module, and its Status / Convictions / Criminal
    // charges / Penalty rows have exactly the shape of a career row: a label
    // and a data cell. They were read as England caps. A module of any kind
    // ends the section it follows.
    if ($(row).children(".infobox-subheader, .infobox-full-data, .infobox-above").length) {
      currentSection = null;
      return;
    }

    if (!currentSection) return;

    const yearsEl = $(row).children("th.infobox-label");
    // A senior row splits into three lettered cells (team / apps / goals) and
    // the club is in the first; a youth row has no numbers to show, so
    // Wikipedia gives it one plain `infobox-data` cell instead. Asking only
    // for `-a` found nothing on a youth row and dropped the whole section.
    // `infobox-data-a` also carries the bare `infobox-data` class, so the
    // fallback picks the same cell on a senior row.
    const lettered = $(row).children("td.infobox-data-a");
    const clubEl = lettered.length ? lettered : $(row).children("td.infobox-data").first();
    const appsEl = $(row).children("td.infobox-data-b");
    const goalsEl = $(row).children("td.infobox-data-c");

    if (!yearsEl.length || !clubEl.length) return;

    // Skip the column header row (Years / Team / Apps / Gls)
    //
    // Read the cell with its hidden sort keys taken out. Wikipedia dates an
    // open-ended spell by printing "–2005" with an invisible "0000" in front
    // of it — aria-hidden, transparent, zero-width to a reader — purely so
    // the row sorts. Gathering every nested span's text swept that up and
    // produced "0000–20050000".
    const yearsCell = yearsEl.clone();
    yearsCell.find('[aria-hidden="true"]').remove();
    const yearsText = yearsCell.text().trim();
    if (yearsText.toLowerCase() === "years") return;
    // An undated youth row is still a youth row.
    //
    // Wikipedia dates a senior spell always and a youth one when somebody
    // bothered: Pedro Contreras's infobox has a Youth career section whose
    // single row is an empty years cell and the word "Real Madrid". Requiring
    // a year threw that away, and with it every academy whose editors wrote
    // the club and no dates — which is a great many of them, and reliably the
    // ones furthest back.
    //
    // Only for youth. A senior row with no years is a row that has lost
    // something, and the apps beside it would be attached to nothing.
    if (!yearsText && currentSection !== "youth") return;

    const club = cellText(clubEl);
    if (!club || club.toLowerCase() === "team") return;

    const clubHref = clubEl.find("a").first().attr("href");
    const clubWikiUrl = wikiArticleUrl(clubHref);

    const years = normalizeYears(stripCitations(yearsText));
    const apps = parseNumber(appsEl.text().trim());
    const goals = parseNumber(goalsEl.text().trim());

    const isLoan = /^\s*→/.test(club);
    const strippedClub = club.replace(/^\s*→\s*/, "").trim();
    const baseName = normalizeClubAlias(
      strippedClub.replace(/\s*\(loan\)\s*$/i, "").trim(),
    );
    const cleanClub = isLoan
      ? `→ ${baseName}${/\(loan\)/i.test(strippedClub) ? "" : " (loan)"}`
      : baseName;

    stints.push({
      sort_order: sortOrder++,
      years,
      club: cleanClub,
      club_wikipedia_url: clubWikiUrl,
      apps,
      goals,
      stint_type: currentSection,
    });
  });

  const fromInternationals = nationalityFromInternationals(stints);
  if (fromInternationals) nationality = fromInternationals;

  // Final fallback: if nationality is still unset, scan each comma-segment of the birthplace
  // against FOOTBALLING_NATIONS (last-to-first, so "Piacenza, Emilia-Romagna, Italy" → "Italy")
  if (!nationality && birthplaceRaw) {
    const segments = (birthplaceRaw as string)
      .split(",")
      .map((s: string) => stripCitations(s).trim())
      .filter(Boolean)
      .reverse();
    for (const seg of segments) {
      const normalized = COUNTRY_NORMALIZE[seg] ?? seg;
      if (FOOTBALLING_NATIONS.has(seg) || FOOTBALLING_NATIONS.has(normalized)) {
        nationality = COUNTRY_NORMALIZE[seg] ?? seg;
        break;
      }
    }
  }

  if (nationality) nationality = COUNTRY_NORMALIZE[nationality] ?? nationality;

  const styleText = findSectionText(
    $,
    "style of play",
    "playing style",
    "player profile",
    "style",
  );
  let all_positions: string | null = null;
  const foundPositions: string[] = [];
  if (styleText) {
    for (const p of extractPositionsFromText(styleText)) {
      if (!foundPositions.includes(p)) foundPositions.push(p);
    }
  }

  // Also check the first real paragraph of the article body
  const firstParaText = $("div.mw-parser-output > p")
    .not(".mw-empty-elt")
    .first()
    .text()
    .trim();
  if (firstParaText) {
    for (const p of extractPositionsFromText(firstParaText)) {
      if (!foundPositions.includes(p)) foundPositions.push(p);
    }
  }

  if (foundPositions.length > 0) all_positions = foundPositions.join(", ");

  // The whole article body, which is where a position the infobox left vague
  // is usually written down. Read only when the box gives nothing usable —
  // see positionFromProse, and positions.ts for what "usable" means.
  // Joined paragraph by paragraph, because cheerio's .text() across a set
  // runs them together with nothing between: "...for Omonia.As a player, he
  // was a midfielder" is one sentence as far as any splitter is concerned,
  // and the merged pair drags another man's job title into his sentence.
  const bodyText = stripCitations(
    $("div.mw-parser-output p")
      .not(".mw-empty-elt")
      // A lead paragraph can carry a <style> block for the IPA spelling, and
      // .text() reads the CSS out with everything else — which buried the
      // sentence saying Gabriel Tamaș "played as a centre-back" under a rule
      // about font sizes.
      .map((_, el) => $(el).clone().find("style, script, sup").remove().end().text())
      .get()
      .join("\n")
      .replace(/[^\S\n]+/g, " "),
  );
  const prose_position = positionFromProse(
    bodyText,
    position,
    (name.split(/\s+/).at(-1) ?? null),
  );

  const honours = scrapeHonours($);

  return {
    name,
    wikipedia_url: url,
    page_kind: classifyPage($),
    full_name: fullName,
    birthplace: birthplaceRaw
      ? (stripCitations(birthplaceRaw).replace(/\s+/g, " ").trim() || null)
      : null,
    nationality,
    position,
    all_positions,
    prose_position,
    style_of_play: styleText ? stripCitations(styleText) : null,
    born,
    died,
    height_cm,
    photo_url,
    ...honours,
    stints,
    league_stats: parseCareerStatistics($),
  };
}

export interface ScrapeManagerResult {
  name: string;
  wikipedia_url: string;
  place_of_birth: string | null;
  born: string | null;
  stints: {
    sort_order: number;
    years: string;
    club: string;
    apps: number | null;
    goals: number | null;
    stint_type: "managerial";
  }[];
}

export async function scrapeManagerWikipedia(
  url: string,
): Promise<ScrapeManagerResult> {
  if (!url.includes("wikipedia.org/wiki/")) {
    throw new Error("URL must be a Wikipedia article URL");
  }

  const res = await fetch(url, {
    headers: { "User-Agent": WIKI_USER_AGENT },
  });
  if (!res.ok) {
    throw new Error(`Wikipedia returned ${res.status}`);
  }

  const html = await res.text();
  const $ = cheerio.load(html);

  const name = stripCitations(
    $("#firstHeading")
      .text()
      .trim()
      .replace(/\s*\(.*?\)\s*$/, "")
      .trim(),
  );
  if (!name) throw new Error("Could not find manager name on page");

  const infobox = $("table.infobox.vcard").first();
  if (!infobox.length)
    throw new Error("No infobox found on this Wikipedia page");

  let place_of_birth: string | null = null;
  let born: string | null = null;

  infobox.find("tr").each((_, row) => {
    const labelEl = $(row).children("th.infobox-label").first();
    if (!labelEl.length) return;
    const label = labelEl.text().trim().toLowerCase();
    const value = $(row).children("td").first();
    if (!value.length) return;

    if (label === "born" || label.includes("date of birth")) {
      born = value.find(".bday").text().trim() || null;

      // Some pages embed birthplace in the born row (td.birthplace or .birthplace span)
      const birthplaceEl = value.find(".birthplace");
      if (birthplaceEl.length) {
        const text = stripCitations(birthplaceEl.text().trim());
        if (text) place_of_birth = text;
      }
    } else if (label === "place of birth" || label.includes("place of birth")) {
      // Many manager pages have a dedicated "Place of birth" row (td.infobox-data.birthplace)
      const text = stripCitations(value.text().trim());
      if (text) place_of_birth = text;
    }
  });

  const stints: ScrapeManagerResult["stints"] = [];
  let inManagerialSection = false;
  let sortOrder = 0;

  infobox.find("tr").each((_, row) => {
    const header = $(row).children("th.infobox-header");
    if (header.length) {
      const headerText = header.text().trim().toLowerCase();
      inManagerialSection =
        headerText.includes("managerial career") ||
        headerText.includes("managing career") ||
        headerText.includes("coaching career");
      return;
    }

    if (!inManagerialSection) return;

    const yearsEl = $(row).children("th.infobox-label");
    // Manager infoboxes use td.infobox-data (colspan=3); footballer infoboxes use td.infobox-data-a/b/c
    const clubEl = $(row).children("td.infobox-data-a, td.infobox-data").first();
    const appsEl = $(row).children("td.infobox-data-b");
    const goalsEl = $(row).children("td.infobox-data-c");

    if (!yearsEl.length || !clubEl.length) return;

    const yearsText =
      yearsEl.find("span").text().trim() || yearsEl.text().trim();
    if (!yearsText || yearsText.toLowerCase() === "years") return;

    const club = cellText(clubEl);
    if (!club || club.toLowerCase() === "team") return;

    const years = normalizeYears(stripCitations(yearsText));
    const apps = parseNumber(appsEl.text().trim());
    const goals = parseNumber(goalsEl.text().trim());

    stints.push({
      sort_order: sortOrder++,
      years,
      club: club.trim(),
      apps,
      goals,
      stint_type: "managerial",
    });
  });

  return { name, wikipedia_url: url, place_of_birth, born, stints };
}

export interface ScrapedXiPlayer {
  name: string;
  position: "GK" | "DF" | "MF" | "FW";
  squadNumber: number | null;
  wikipediaUrl: string | null;
}

export interface MatchScrapeResult {
  matchName: string;
  year: number;
  competition: string;
  homeTeam: string;
  awayTeam: string;
  homePlayers: ScrapedXiPlayer[];
  awayPlayers: ScrapedXiPlayer[];
}

export function isBbcSportUrl(url: string): boolean {
  return /news\.bbc\.co\.uk|bbc\.co\.uk\/sport/.test(url);
}

function bbcPosition(index: number): "GK" | "DF" | "MF" | "FW" {
  if (index === 0) return "GK";
  if (index <= 4) return "DF";
  if (index <= 8) return "MF";
  return "FW";
}

async function scrapeBbcMatchLineups(url: string): Promise<MatchScrapeResult> {
  const res = await fetch(url, {
    headers: { "User-Agent": WIKI_USER_AGENT },
  });
  if (!res.ok) throw new Error(`BBC fetch failed: ${res.status}`);
  const html = await res.text();

  // Match title: "BBC SPORT | Football | FA Cup | Chelsea 1-2 Liverpool"
  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  const titleFull = titleMatch?.[1] ?? "";
  const titleParts = titleFull.split(" | ");
  const matchName =
    titleParts[titleParts.length - 1]?.trim() ?? titleFull.trim();

  // Year from publication date meta
  const dateMatch = html.match(
    /<meta[^>]+name="OriginalPublicationDate"[^>]+content="(\d{4})/i,
  );
  const year = dateMatch ? parseInt(dateMatch[1]) : new Date().getFullYear();

  // Competition from Section meta, refined by deriveCompetition
  const sectionMatch = html.match(
    /<meta[^>]+name="Section"[^>]+content="([^"]+)"/i,
  );
  const section = sectionMatch?.[1] ?? "";
  const competition = deriveCompetition(section || matchName);

  // Extract lineups: <b>Team:</b> or <b>Team</b>: followed by comma-separated players then <br
  // [^\r\n]*? stays on a single line; HTML tags stripped after capture for <a>-linked names.
  const lineupRe =
    /<b>([^:<\n]+?)(?::\s*<\/b>|<\/b>\s*:)\s*([^\r\n]*?)(?=<br)/gi;
  const lineups: Array<{ team: string; players: ScrapedXiPlayer[] }> = [];

  let m: RegExpExecArray | null;
  while ((m = lineupRe.exec(html)) !== null) {
    const team = m[1].trim();
    const raw = m[2]
      .replace(/<[^>]+>/g, " ") // strip HTML tags (e.g. <a> links around player names)
      .replace(/\.\s*$/, "")
      .trim();

    const players: ScrapedXiPlayer[] = raw
      .split(/,\s*/)
      .map((s) => s.replace(/\s*\([^)]*\d[^)]*\)$/, "").trim()) // strip (Sub 45) annotations
      .filter(Boolean)
      .slice(0, 11)
      .map((name, i) => ({
        name,
        position: bbcPosition(i),
        squadNumber: i + 1,
        wikipediaUrl: null,
      }));

    if (players.length >= 11) {
      lineups.push({ team, players });
    }
  }

  if (lineups.length < 2) {
    const found =
      lineups
        .map((l) => `"${l.team}" (${l.players.length} players)`)
        .join(", ") || "none";
    const snippet = html
      .substring(html.search(/<b>/i), html.search(/<b>/i) + 500)
      .replace(/\s+/g, " ");
    throw new Error(
      `Could not find two lineup tables on this page (found ${lineups.length}: ${found}). First <b> section: ${snippet}`,
    );
  }

  return {
    matchName,
    year,
    competition,
    homeTeam: lineups[0].team,
    awayTeam: lineups[1].team,
    homePlayers: lineups[0].players,
    awayPlayers: lineups[1].players,
  };
}

export async function scrapeMatchLineups(
  url: string,
): Promise<MatchScrapeResult> {
  if (isBbcSportUrl(url)) return scrapeBbcMatchLineups(url);

  if (!url.includes("wikipedia.org/wiki/")) {
    throw new Error("URL must be a Wikipedia article URL");
  }

  const res = await fetch(url, {
    headers: { "User-Agent": WIKI_USER_AGENT },
  });
  if (!res.ok) {
    throw new Error(`Wikipedia returned ${res.status}`);
  }

  const html = await res.text();
  const $ = cheerio.load(html);

  const rawTitle = $("#firstHeading").text().trim();
  const matchName = stripCitations(rawTitle);
  const yearMatch = matchName.match(/\d{4}/);
  const year = yearMatch ? parseInt(yearMatch[0]) : new Date().getFullYear();
  const competition = deriveCompetition(matchName);

  // Try to find exactly two lineup tables (one per team)
  const lineupTables = findLineupTables($);

  if (lineupTables.length < 2) {
    throw new Error(
      `Could not find two lineup tables on this page (found ${lineupTables.length}). ` +
        `Try adding the match manually.`,
    );
  }

  const [homeTable, awayTable] = lineupTables.slice(0, 2);
  const [homeTeam, awayTeam] = extractTeamNames($, lineupTables);
  const homePlayers = parseLineupTable($, homeTable);
  const awayPlayers = parseLineupTable($, awayTable);

  if (homePlayers.length < 11 || awayPlayers.length < 11) {
    throw new Error(
      `Expected 11 players per team but found ${homePlayers.length} and ${awayPlayers.length}. ` +
        `Try adding the match manually.`,
    );
  }

  return {
    matchName,
    year,
    competition,
    homeTeam: normalizeClubAlias(homeTeam),
    awayTeam: normalizeClubAlias(awayTeam),
    homePlayers: homePlayers.slice(0, 11),
    awayPlayers: awayPlayers.slice(0, 11),
  };
}

function isPositionCode(text: string): boolean {
  // Accept any 2–5 uppercase letter code with no spaces or digits.
  // Wikipedia pages use many variants (RCB, LCB, RCM, LCM, IWB, CWB, …) beyond the common list.
  return /^[A-Z]{2,5}$/.test(text.trim());
}

function findLineupTables($: CheerioAPI): AnyNode[] {
  // Strategy 0: Wikipedia standard match lineup format.
  // These tables use style="font-size:90%" and have rows where the first <td>
  // is a position code (GK, RB, CB, LB, CM, etc.) followed by squad number in <b>.
  const newFormatCandidates: AnyNode[] = [];
  $("table").each((_i: number, table: AnyNode) => {
    const style = ($(table).attr("style") ?? "").replace(/\s+/g, "");
    if (!style.includes("font-size:90%")) return;
    let positionRowCount = 0;
    let hitSubs = false;
    $(table)
      .find("tr")
      .each((_j: number, row: AnyNode) => {
        if (hitSubs) return;
        const cells = $(row).find("td");
        if (!cells.length) return;
        const firstText = $(cells[0]).text().trim();
        if (/^substitutes?/i.test(firstText)) {
          hitSubs = true;
          return;
        }
        if (isPositionCode(firstText)) positionRowCount++;
      });
    if (positionRowCount >= 10) newFormatCandidates.push(table);
  });
  if (newFormatCandidates.length >= 2) return newFormatCandidates.slice(0, 2);

  // Strategy 1: wikitable format with No./Pos. column headers and 11+ numbered rows
  const candidates: AnyNode[] = [];
  $("table.wikitable").each((_i: number, table: AnyNode) => {
    const rows = $(table).find("tr");
    let playerRows = 0;
    let hasPositionCol = false;
    let hasNumberCol = false;

    rows.each((_j: number, row: AnyNode) => {
      const cells = $(row).find("td");
      if (cells.length < 2) return;

      const firstCell = $(cells[0]).text().trim();
      const isNumberRow = /^\d{1,2}$/.test(firstCell);
      if (isNumberRow) playerRows++;

      $(row)
        .find("th")
        .each((_k: number, th: AnyNode) => {
          const text = $(th).text().trim().toLowerCase();
          if (/^pos\.?$|^position$/.test(text)) hasPositionCol = true;
          if (/^no\.?$|^#$/.test(text)) hasNumberCol = true;
        });
    });

    if ((hasPositionCol || hasNumberCol) && playerRows >= 11) {
      candidates.push(table);
    }
  });
  if (candidates.length >= 2) return candidates;

  // Fallback: find wikitables near section headings
  const sectionTables: AnyNode[] = [];
  const sectionHeadings = [
    "Starting_lineups",
    "Match_details",
    "Match",
    "Line-ups",
    "Lineups",
  ];

  for (const headingId of sectionHeadings) {
    const span = $(`span#${headingId}`).first();
    if (!span.length) continue;

    span
      .closest("h2, h3")
      .nextAll()
      .each((_i: number, sibling: AnyNode) => {
        const name =
          "name" in sibling ? (sibling as { name: string }).name : "";
        if (/^h[23]$/i.test(name)) return false;
        $(sibling)
          .find("table.wikitable")
          .each((_j: number, t: AnyNode) => {
            sectionTables.push(t);
          });
        if ($(sibling).is("table.wikitable")) sectionTables.push(sibling);
      });

    if (sectionTables.length >= 2) return sectionTables.slice(0, 2);
  }

  return candidates.length > 0 ? candidates : sectionTables;
}

function extractTeamNames(
  $: CheerioAPI,
  lineupTables: AnyNode[],
): [string, string] {
  // The two lineup tables sit in sibling <td>s inside a <table width="100%"> (lineup outer table).
  // Team names are in centred <b> elements inside the kit table that immediately precedes it.
  let outerTable: ReturnType<typeof $> | null = null;

  $("table").each((_i: number, t: AnyNode) => {
    if (outerTable) return;
    const tWidth = $(t).attr("width") ?? "";
    const tStyle = ($(t).attr("style") ?? "").replace(/\s+/g, "");
    if (tWidth !== "100%" && !/width:100%/.test(tStyle)) return;
    // Check if both lineup tables are descendants of this table
    let count = 0;
    lineupTables.forEach((lt) => {
      if (
        $(t)
          .find("table")
          .filter((_j: number, inner: AnyNode) => inner === lt).length > 0
      )
        count++;
    });
    if (count >= 2) outerTable = $(t);
  });

  if (outerTable) {
    const prevTable = (outerTable as ReturnType<typeof $>).prev("table");
    if (prevTable.length) {
      const names: string[] = [];
      prevTable.find("div").each((_i: number, div: AnyNode) => {
        if (names.length >= 2) return;
        if (!/text-align\s*:\s*center/i.test($(div).attr("style") ?? ""))
          return;
        const bText = stripCitations($(div).find("b").first().text().trim());
        if (
          bText &&
          bText.length > 1 &&
          bText.length < 60 &&
          !/^\d/.test(bText)
        ) {
          names.push(bText);
        }
      });
      if (names.length === 2) return [names[0], names[1]];
    }
  }

  // Fallback: per-table extraction
  return [
    extractTeamName($, lineupTables[0]),
    extractTeamName($, lineupTables[1]),
  ];
}

function extractTeamName($: CheerioAPI, table: AnyNode): string {
  // For font-size:90% lineup tables, the team name lives in the parent <td> —
  // either inside a centred div (formation diagram label) or as a standalone <b>.
  const tableStyle = ($(table).attr("style") ?? "").replace(/\s+/g, "");
  if (tableStyle.includes("font-size:90%")) {
    const parentTd = $(table).closest("td");
    if (parentTd.length) {
      let teamName = "";
      parentTd.find("div").each((_i: number, div: AnyNode) => {
        if (!/text-align\s*:\s*center/i.test($(div).attr("style") ?? ""))
          return;
        const bText = $(div).find("b").first().text().trim();
        if (bText && bText.length > 1 && bText.length < 60) {
          teamName = bText;
          return false;
        }
      });
      if (teamName) return stripCitations(teamName);

      // Fallback: first <b> in parent td not inside the lineup table itself
      parentTd.find("b").each((_i: number, b: AnyNode) => {
        if ($(b).closest("table").get(0) === $(table).get(0)) return;
        const text = $(b).text().trim();
        if (text && text.length > 2 && text.length < 60 && !/^\d/.test(text)) {
          teamName = text;
          return false;
        }
      });
      if (teamName) return stripCitations(teamName);
    }
  }

  const caption = $(table).find("caption").first().text().trim();
  if (caption) return stripCitations(caption);

  let teamName = "";
  $(table)
    .find("tr")
    .each((_i: number, row: AnyNode) => {
      const th = $(row).find("th[colspan]").first();
      if (th.length) {
        const text = stripCitations(th.text().trim());
        if (text && !/^(no\.?|pos\.?|player|#)$/i.test(text)) {
          teamName = text;
          return false;
        }
      }
    });
  if (teamName) return teamName;

  $(table)
    .find("tr:first-child th")
    .each((_i: number, th: AnyNode) => {
      const text = stripCitations($(th).text().trim());
      if (text && !/^(no\.?|pos\.?|player|#)$/i.test(text)) {
        teamName = text;
        return false;
      }
    });

  return teamName || "Unknown Team";
}

function parseLineupTable($: CheerioAPI, table: AnyNode): ScrapedXiPlayer[] {
  const players: ScrapedXiPlayer[] = [];
  let hitSubs = false;

  $(table)
    .find("tr")
    .each((_i: number, row: AnyNode) => {
      if (hitSubs) return;
      const cells = $(row).find("td");
      if (cells.length < 2) return;

      const firstCellText = $(cells[0]).text().trim();

      // Stop collecting at the substitutes divider
      if (/^substitutes?/i.test(firstCellText)) {
        hitSubs = true;
        return;
      }

      let squadNumber: number | null = null;
      let position: "GK" | "DF" | "MF" | "FW";
      let nameCell: ReturnType<CheerioAPI>;

      if (isPositionCode(firstCellText)) {
        // Wikipedia standard format: Pos | Squad# (in <b>) | Name
        position = normalizePosition(firstCellText);
        const numText =
          $(cells[1]).find("b").first().text().trim() ||
          $(cells[1]).text().trim();
        squadNumber = /^\d+$/.test(numText) ? parseInt(numText) : null;
        nameCell = $(cells.length >= 3 ? cells[2] : cells[1]);
      } else if (/^\d{1,2}$/.test(firstCellText)) {
        // Wikitable format: Squad# | Pos | Name
        squadNumber = parseInt(firstCellText) || null;
        const rawPos = stripCitations($(cells[1]).text().trim());
        position = normalizePosition(rawPos);
        nameCell = $(cells.length >= 3 ? cells[2] : cells[1]);
      } else {
        return;
      }

      // Skip flag image anchors (empty text) — player link is the first anchor with text
      const nameLink = nameCell
        .find("a")
        .filter((_: number, a: AnyNode) => $(a).text().trim().length > 0)
        .first();
      let name = nameLink.length
        ? stripCitations(nameLink.text().trim())
        : stripCitations(
            nameCell.clone().find("sup, small").remove().end().text().trim(),
          );

      name = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (!name) return;

      const href = nameLink.attr("href");
      const wikipediaUrl = wikiArticleUrl(href);

      players.push({ name, position, squadNumber, wikipediaUrl });
    });

  return players;
}

function normalizePosition(raw: string): "GK" | "DF" | "MF" | "FW" {
  const s = raw.trim().toUpperCase();
  if (/^GK$|^G$|^GOALKEEPER/.test(s)) return "GK";
  if (/^(DF|DEF|D|SW|WB|CB|RB|LB|RCB|LCB|RWB|LWB|IWB|CWB)$|^BACK/.test(s))
    return "DF";
  if (/^(FW|CF|ST|SS|RW|LW|RF|LF)$|^F$|^FOR|^WIN|^STR/.test(s)) return "FW";
  return "MF";
}

export function deriveCompetition(matchName: string): string {
  if (/UEFA Champions League/i.test(matchName)) return "UEFA Champions League";
  if (/UEFA Cup|UEFA Europa League/i.test(matchName))
    return "UEFA Europa League";
  if (/UEFA Super Cup/i.test(matchName)) return "UEFA Super Cup";
  if (/FIFA World Cup/i.test(matchName) || /World Cup Final/i.test(matchName))
    return "FIFA World Cup";
  if (/European Championship|UEFA Euro|Euro \d{4}/i.test(matchName))
    return "UEFA European Championship";
  if (/Copa América/i.test(matchName)) return "Copa América";
  if (/FA Cup/i.test(matchName)) return "FA Cup";
  if (/Copa del Rey/i.test(matchName)) return "Copa del Rey";
  if (/Coppa Italia/i.test(matchName)) return "Coppa Italia";
  if (/DFB-Pokal/i.test(matchName)) return "DFB-Pokal";
  if (/Intercontinental Cup/i.test(matchName)) return "Intercontinental Cup";
  if (/Club World Cup/i.test(matchName)) return "FIFA Club World Cup";
  // Strip leading year(s) to get the competition name
  return matchName
    .replace(/^\d{4}(?:[–\-]\d{2,4})?\s+/, "")
    .replace(/\s+final$/i, "")
    .trim();
}

// Wikipedia answers to a title under two spellings — the raw-unicode slug
// ("Lothar_Matthäus") and the percent-encoded one ("Lothar_Matth%C3%A4us")
// — and this codebase has stored both over the years. String equality on the
// URL therefore misses, which is how a second Lothar Matthäus came to exist
// and then appeared twice on the same Tenable board. Every spelling of the
// same article, so a lookup can ask for all of them at once.
export function wikiUrlVariants(url: string): string[] {
  const [base, slug] = url.split("/wiki/");
  if (!slug) return [url];
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    // A slug with a stray % is not percent-encoding; take it as written.
  }
  const forms = new Set([slug, decoded, encodeURIComponent(decoded).replace(/%2F/gi, "/")]);
  return [...forms].map((f) => `${base}/wiki/${f}`);
}

export function normalizeClubAlias(club: string): string {
  const stripped = club.replace(/^→\s*/, "").replace(/\s*\((loan|trial)\)\s*$/i, "").trim();
  return CLUB_ALIASES[stripped] ?? stripped;
}

// Expands a wikitable into a full row×col grid, filling in cells that span
// multiple rows (rowspan) so every row has the correct element at every column.
function expandTableRowspans(
  $: CheerioAPI,
  table: ReturnType<CheerioAPI>,
): (AnyNode | null)[][] {
  const grid: (AnyNode | null)[][] = [];
  const pending = new Map<number, { el: AnyNode; rowsLeft: number }>();

  table.find("tr").each((_i, tr) => {
    const row: (AnyNode | null)[] = [];
    let srcCells = $(tr).children("td, th").toArray();
    let srcIdx = 0;

    for (let col = 0; srcIdx < srcCells.length || pending.size > 0; col++) {
      if (pending.has(col)) {
        const p = pending.get(col)!;
        row.push(p.el);
        p.rowsLeft--;
        if (p.rowsLeft === 0) pending.delete(col);
      } else if (srcIdx < srcCells.length) {
        const td = srcCells[srcIdx++];
        const rowspan = parseInt($(td).attr("rowspan") ?? "1") || 1;
        const colspan = parseInt($(td).attr("colspan") ?? "1") || 1;
        for (let c = 0; c < colspan; c++) {
          row.push(td);
          if (rowspan > 1)
            pending.set(col + c, { el: td, rowsLeft: rowspan - 1 });
        }
        col += colspan - 1;
      } else {
        break;
      }
    }

    if (row.length > 0) grid.push(row);
  });

  return grid;
}

function cellTextWithBr($: CheerioAPI, el: AnyNode): string {
  const clone = $(el).clone();
  clone.find("br").replaceWith(" / ");
  return clone.text().trim();
}

export interface CompetitionScrapeResult {
  name: string;
  topScorers: {
    name: string;
    wikipediaUrl: string;
    club: string;
    goals: number;
    rank: number;
  }[];
  hatTricks: {
    name: string;
    wikipediaUrl: string;
    forClub: string;
    againstClub: string;
  }[];
  topAssists: {
    name: string;
    wikipediaUrl: string;
    club: string;
    assists: number;
    rank: number;
  }[];
  playerOfSeason: { name: string; wikipediaUrl: string } | null;
  managerOfSeason: { name: string; wikipediaUrl: string } | null;
  pfaTeamOfYear: {
    name: string;
    wikipediaUrl: string | null;
    position: "GK" | "DF" | "MF" | "FW";
    squadNumber: number;
    club: string | null;
  }[];
}

function findTableAfterHeading(
  $: CheerioAPI,
  headingId: string,
): ReturnType<CheerioAPI> | null {
  // Handle both old format (<h4><span id="..."></span></h4>) and
  // new Wikipedia format (<div class="mw-heading"><h4 id="..."></h4></div>)
  const el = $(`#${headingId}`).first();
  if (!el.length) return null;

  const heading = el.is("h1,h2,h3,h4,h5,h6")
    ? el
    : el.closest("h1,h2,h3,h4,h5,h6");
  if (!heading.length) return null;

  const parentClass = heading.parent().attr("class") ?? "";
  const container =
    heading.parent().is("div") && parentClass.includes("mw-heading")
      ? heading.parent()
      : heading;

  let found: ReturnType<CheerioAPI> | null = null;
  container.nextAll().each((_i, sibling) => {
    if (found) return false;
    const sib = $(sibling);
    if (sib.is("h1,h2,h3,h4,h5,h6")) return false;
    if ((sib.attr("class") ?? "").includes("mw-heading")) return false;
    const table = sib.is("table.wikitable")
      ? sib
      : sib.find("table.wikitable").first();
    if (table.length) {
      found = table;
      return false;
    }
  });
  return found;
}

function findTableAfterAnyHeading(
  $: CheerioAPI,
  ...headingIds: string[]
): ReturnType<CheerioAPI> | null {
  for (const id of headingIds) {
    const t = findTableAfterHeading($, id);
    if (t) return t;
  }
  return null;
}

// Detect column indices from the <th> header row of a wikitable
function detectColumns(
  $: CheerioAPI,
  table: ReturnType<CheerioAPI>,
  ...labels: string[]
): number[] {
  let headerCells: ReturnType<CheerioAPI> | null = null;
  table.find("tr").each((_i, row) => {
    const ths = $(row).find("th");
    if (ths.length >= 2) {
      headerCells = ths;
      return false;
    }
  });
  if (!headerCells) return labels.map((_, i) => i);
  return labels.map((label) => {
    let found = -1;
    headerCells!.each((i, th) => {
      if ($(th).text().trim().toLowerCase().includes(label.toLowerCase())) {
        found = i;
        return false;
      }
    });
    return found;
  });
}

export async function scrapeCompetitionPage(
  url: string,
): Promise<CompetitionScrapeResult> {
  if (!url.includes("wikipedia.org/wiki/")) {
    throw new Error("URL must be a Wikipedia article URL");
  }

  const res = await fetch(url, {
    headers: { "User-Agent": WIKI_USER_AGENT },
  });
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`);

  const html = await res.text();
  const $ = cheerio.load(html);

  const name = stripCitations($("#firstHeading").text().trim());
  if (!name) throw new Error("Could not find page title");

  // Helper: find first <a> with non-empty text and a /wiki/ href (skips flag icon links)
  function wikiLink(el: ReturnType<CheerioAPI>) {
    return el
      .find("a")
      .filter((_i, a) => {
        const href = $(a).attr("href") ?? "";
        return isWikiArticleHref(href) && $(a).text().trim().length > 0;
      })
      .first();
  }

  // --- Annual awards ---
  let playerOfSeason: CompetitionScrapeResult["playerOfSeason"] = null;
  let managerOfSeason: CompetitionScrapeResult["managerOfSeason"] = null;

  const awardsTable = findTableAfterAnyHeading(
    $,
    "Annual_awards",
    "Season_awards",
    "Awards",
    "Award",
  );
  if (awardsTable) {
    awardsTable.find("tr").each((_i, row) => {
      const cells = $(row).find("td");
      if (cells.length < 2) return;
      const award = $(cells[0]).text().toLowerCase();
      // Winner cell is 1 (or 2 in tables with Award | Category | Winner | Club)
      for (let ci = 1; ci < cells.length; ci++) {
        const link = wikiLink($(cells[ci]));
        if (!link.length) continue;
        const winnerName = stripCitations(link.text().trim());
        const href = link.attr("href") ?? "";
        const winnerUrl = wikiArticleUrl(href) ?? "";
        if (!winnerName || !winnerUrl) continue;
        if (
          award.includes("player of the season") ||
          award.includes("players' player") ||
          award.includes("player of the year")
        ) {
          if (!playerOfSeason) {
            playerOfSeason = { name: winnerName, wikipediaUrl: winnerUrl };
          }
        } else if (
          award.includes("manager of the season") ||
          award.includes("manager of the year")
        ) {
          if (!managerOfSeason) {
            managerOfSeason = { name: winnerName, wikipediaUrl: winnerUrl };
          }
        }
        break;
      }
    });
  }

  // Fallback: individual award heading paragraphs (e.g. 2002–03 style where each award has its own section)
  function extractAwardFromHeading(
    headingId: string,
  ): { name: string; wikipediaUrl: string } | null {
    const el = $(`#${headingId}`).first();
    if (!el.length) return null;
    const heading = el.is("h1,h2,h3,h4,h5,h6")
      ? el
      : el.closest("h1,h2,h3,h4,h5,h6");
    if (!heading.length) return null;
    const container =
      heading.parent().is("div") &&
      (heading.parent().attr("class") ?? "").includes("mw-heading")
        ? heading.parent()
        : heading;
    let found: { name: string; wikipediaUrl: string } | null = null;
    container.nextAll().each((_i, sib) => {
      if (found) return false;
      const s = $(sib);
      if (
        (s.attr("class") ?? "").includes("mw-heading") ||
        s.is("h1,h2,h3,h4,h5,h6")
      )
        return false;
      if (!s.is("p") || !s.text().trim()) return;
      const link = s
        .find('a[href^="/wiki/"]')
        .filter((_j: number, a: AnyNode) => {
          const href = $(a).attr("href") ?? "";
          return (
            !href.includes(":") &&
            !/award|season|year|trophy|boot|glove|_f\.c\.|_fc$/i.test(href) &&
            $(a).text().trim().length > 0
          );
        })
        .first();
      if (!link.length) return;
      const personName = stripCitations(link.text().trim());
      const href = link.attr("href") ?? "";
      if (personName && href) {
        found = {
          name: personName,
          wikipediaUrl: `https://en.wikipedia.org${href}`,
        };
        return false;
      }
    });
    return found;
  }

  if (!playerOfSeason) {
    for (const id of [
      "Premier_League_Player_of_the_Year",
      "Player_of_the_Season",
      "Player_of_the_Year",
    ]) {
      const result = extractAwardFromHeading(id);
      if (result) {
        playerOfSeason = result;
        break;
      }
    }
  }
  if (!managerOfSeason) {
    for (const id of [
      "Premier_League_Manager_of_the_Year",
      "Manager_of_the_Year",
      "Manager_of_the_Season",
    ]) {
      const result = extractAwardFromHeading(id);
      if (result) {
        managerOfSeason = result;
        break;
      }
    }
  }

  // --- Top scorers ---
  const topScorers: CompetitionScrapeResult["topScorers"] = [];
  const scorersTable = findTableAfterAnyHeading(
    $,
    "Top_scorers",
    "Top_goalscorers",
    "Goalscorers",
    "Top_goal_scorers",
    "Leading_scorers",
    "Pichichi_Trophy",
    "Capocannoniere",
  );
  if (scorersTable) {
    const [rankIdx, playerIdx, clubIdx, goalsIdx] = detectColumns(
      $,
      scorersTable,
      "rank",
      "player",
      "club",
      "goal",
    );
    const grid = expandTableRowspans($, scorersTable);
    let rankCounter = 1;
    for (const cells of grid) {
      if (!cells.length) continue;
      const playerCell = playerIdx >= 0 ? cells[playerIdx] : null;
      const link = playerCell ? wikiLink($(playerCell)) : null;
      if (!link || !link.length) continue;

      const playerName = stripCitations(link.text().trim());
      if (!playerName || playerName.toLowerCase() === "player") continue;
      const href = link.attr("href") ?? "";
      const wikiUrl = wikiArticleUrl(href) ?? "";

      let rank = rankCounter;
      const rankCell = rankIdx >= 0 ? cells[rankIdx] : null;
      if (rankCell) {
        const r = parseInt($(rankCell).text().trim());
        if (!isNaN(r)) rank = r;
      }

      const clubCell = clubIdx >= 0 ? cells[clubIdx] : null;
      const club = clubCell
        ? normalizeClubAlias(stripCitations(cellTextWithBr($, clubCell)))
        : "";

      const goalsCell = goalsIdx >= 0 ? cells[goalsIdx] : null;
      const goals = goalsCell ? parseInt($(goalsCell).text().trim()) : NaN;

      if (!club || isNaN(goals)) continue;
      topScorers.push({
        name: playerName,
        wikipediaUrl: wikiUrl,
        club,
        goals,
        rank,
      });
      rankCounter = rank + 1;
    }
  }

  // Fallback: goalscorers in dl/dt + ul/li format (e.g. FIFA World Cup Statistics section)
  if (topScorers.length === 0) {
    const el = $("#Goalscorers").first();
    if (el.length) {
      const heading = el.is("h1,h2,h3,h4,h5,h6")
        ? el
        : el.closest("h1,h2,h3,h4,h5,h6");
      const container =
        heading.parent().is("div") &&
        (heading.parent().attr("class") ?? "").includes("mw-heading")
          ? heading.parent()
          : heading;

      let currentGoals = 0;
      let rank = 1;

      container.nextAll().each((_i, sib) => {
        const s = $(sib);
        if (
          (s.attr("class") ?? "").includes("mw-heading") ||
          s.is("h1,h2,h3,h4,h5,h6")
        )
          return false;

        if (s.is("dl")) {
          const dtText = s.find("dt").first().text().trim();
          const match = dtText.match(/^(\d+)\s+goals?$/i);
          currentGoals = match ? parseInt(match[1]) : 0;
          return;
        }

        if (currentGoals === 0) return;

        const liEls = s.is("ul") ? s.children("li") : s.find("ul li");
        if (!liEls.length) return;

        const entries: { name: string; wikiUrl: string; country: string }[] =
          [];
        liEls.each((_j, li) => {
          const liEl = $(li);
          const country =
            liEl.find(".flagicon img").first().attr("alt")?.trim() ?? "";
          const link = liEl
            .find("a")
            .filter((_k, a) => {
              const href = $(a).attr("href") ?? "";
              return isWikiArticleHref(href) && $(a).text().trim().length > 0;
            })
            .first();
          if (!link.length) return;
          const playerName = stripCitations(link.text().trim());
          if (!playerName) return;
          const href = link.attr("href") ?? "";
          entries.push({
            name: playerName,
            wikiUrl: `https://en.wikipedia.org${href}`,
            country,
          });
        });

        for (const p of entries) {
          topScorers.push({
            name: p.name,
            wikipediaUrl: p.wikiUrl,
            club: p.country,
            goals: currentGoals,
            rank,
          });
        }
        rank += entries.length;
      });
    }
  }

  // --- Hat-tricks (optional) ---
  const hatTricks: CompetitionScrapeResult["hatTricks"] = [];
  const hatTable = findTableAfterAnyHeading(
    $,
    "Hat-tricks",
    "Hat_tricks",
    "Hat_trick",
  );
  if (hatTable) {
    const [playerIdx, forIdx, againstIdx] = detectColumns(
      $,
      hatTable,
      "player",
      "for",
      "against",
    );
    hatTable.find("tr").each((_i, row) => {
      const cells = $(row).find("td");
      if (cells.length < 3) return;
      const pIdx = playerIdx >= 0 ? playerIdx : 0;
      const fIdx = forIdx >= 0 ? forIdx : 1;
      const aIdx = againstIdx >= 0 ? againstIdx : 2;
      const link = wikiLink($(cells[pIdx]));
      if (!link.length) return;
      const playerName = stripCitations(link.text().trim());
      if (!playerName || playerName.toLowerCase() === "player") return;
      const href = link.attr("href") ?? "";
      const wikiUrl = wikiArticleUrl(href) ?? "";
      const forClub = normalizeClubAlias(
        stripCitations($(cells[fIdx]).text().trim()),
      );
      const againstClub = normalizeClubAlias(
        stripCitations($(cells[aIdx]).text().trim()),
      );
      if (!forClub || !againstClub) return;
      hatTricks.push({
        name: playerName,
        wikipediaUrl: wikiUrl,
        forClub,
        againstClub,
      });
    });
  }

  // --- Top assists (optional) ---
  const topAssists: CompetitionScrapeResult["topAssists"] = [];
  const assistsTable = findTableAfterAnyHeading(
    $,
    "Top_assists",
    "Assists",
    "Most_assists",
  );
  if (assistsTable) {
    const [rankIdx, playerIdx, clubIdx, assistsColIdx] = detectColumns(
      $,
      assistsTable,
      "rank",
      "player",
      "club",
      "assist",
    );
    const grid = expandTableRowspans($, assistsTable);
    let rankCounter = 1;
    for (const cells of grid) {
      if (!cells.length) continue;
      const playerCell = playerIdx >= 0 ? cells[playerIdx] : null;
      const link = playerCell ? wikiLink($(playerCell)) : null;
      if (!link || !link.length) continue;

      const playerName = stripCitations(link.text().trim());
      if (!playerName || playerName.toLowerCase() === "player") continue;
      const href = link.attr("href") ?? "";
      const wikiUrl = wikiArticleUrl(href) ?? "";

      let rank = rankCounter;
      const rankCell = rankIdx >= 0 ? cells[rankIdx] : null;
      if (rankCell) {
        const r = parseInt($(rankCell).text().trim());
        if (!isNaN(r)) rank = r;
      }

      const clubCell = clubIdx >= 0 ? cells[clubIdx] : null;
      const club = clubCell
        ? normalizeClubAlias(stripCitations(cellTextWithBr($, clubCell)))
        : "";

      const assistsCell = assistsColIdx >= 0 ? cells[assistsColIdx] : null;
      const assists = assistsCell
        ? parseInt($(assistsCell).text().trim())
        : NaN;

      if (!club || isNaN(assists)) continue;
      topAssists.push({
        name: playerName,
        wikipediaUrl: wikiUrl,
        club,
        assists,
        rank,
      });
      rankCounter = rank + 1;
    }
  }

  // --- PFA Team of the Year ---
  const pfaTeamOfYear: CompetitionScrapeResult["pfaTeamOfYear"] = [];
  const POSITION_MAP: Record<string, "GK" | "DF" | "MF" | "FW"> = {
    goalkeeper: "GK",
    defence: "DF",
    defenders: "DF",
    midfield: "MF",
    midfielders: "MF",
    attack: "FW",
    forwards: "FW",
    strikers: "FW",
  };
  const SQUAD_START: Record<"GK" | "DF" | "MF" | "FW", number> = {
    GK: 1,
    DF: 2,
    MF: 6,
    FW: 10,
  };
  const squadCounters: Record<"GK" | "DF" | "MF" | "FW", number> = {
    GK: 1,
    DF: 2,
    MF: 6,
    FW: 10,
  };

  // Some season pages render TOTY links as surname-only ("James", "Fàbregas").
  // The href carries the full name — derive it from the slug when it has more
  // name tokens than the visible text (e.g. /wiki/David_James_(footballer...) → "David James").
  const fullNameFromUrl = (url: string | null, fallback: string): string => {
    if (!url) return fallback;
    const slug = url.split("/wiki/")[1];
    if (!slug) return fallback;
    const decoded = decodeURIComponent(slug)
      .replace(/_/g, " ")
      .replace(/\s*\([^)]*\)\s*$/, "")
      .trim();
    if (!decoded) return fallback;
    return decoded.split(/\s+/).length > fallback.split(/\s+/).length ? decoded : fallback;
  };

  // Find the wikitable whose first th contains "PFA Team of the Year"
  $("table.wikitable").each((_i, table) => {
    if (pfaTeamOfYear.length > 0) return false;
    const firstTh = $(table).find("th").first().text();
    if (
      !firstTh.toLowerCase().includes("pfa team of the year") &&
      !firstTh.toLowerCase().includes("pfa")
    )
      return;

    let currentPosition: "GK" | "DF" | "MF" | "FW" | null = null;
    squadCounters.GK = SQUAD_START.GK;
    squadCounters.DF = SQUAD_START.DF;
    squadCounters.MF = SQUAD_START.MF;
    squadCounters.FW = SQUAD_START.FW;

    $(table)
      .find("tr")
      .each((_j, row) => {
        const cells = $(row).find("td").toArray();
        if (!cells.length) return;

        // Club name is in parentheses in the same cell as the player link: "Player Name (Club)"
        const extractClubFromCell = (cell: AnyNode): string | null => {
          const cellText = stripCitations($(cell).text());
          const match = cellText.match(/\(([^)]{2,50})\)\s*$/);
          if (!match) return null;
          const normalized = normalizeClubAlias(match[1].trim());
          return normalized && normalized.length > 0 ? normalized : null;
        };

        // Position group row: first cell has bold text with position name
        const firstCellText = $(cells[0])
          .find("b")
          .first()
          .text()
          .trim()
          .toLowerCase();
        if (firstCellText) {
          const pos = POSITION_MAP[firstCellText];
          if (pos) {
            currentPosition = pos;
            for (let k = 1; k < cells.length; k++) {
              const link = wikiLink($(cells[k]));
              if (!link.length) continue;
              const playerName = stripCitations(link.text().trim());
              if (!playerName) continue;
              const href = link.attr("href") ?? "";
              const wikiUrl = wikiArticleUrl(href);
              pfaTeamOfYear.push({
                name: fullNameFromUrl(wikiUrl, playerName),
                wikipediaUrl: wikiUrl,
                position: currentPosition!,
                squadNumber: squadCounters[currentPosition!]++,
                club: extractClubFromCell(cells[k]),
              });
            }
            return;
          }
        }

        // Plain player row (some formats put each player in its own row under position header)
        if (!currentPosition) return;
        for (let k = 0; k < cells.length; k++) {
          const link = wikiLink($(cells[k]));
          if (!link.length) continue;
          const playerName = stripCitations(link.text().trim());
          if (!playerName) continue;
          const href = link.attr("href") ?? "";
          const wikiUrl = wikiArticleUrl(href);
          pfaTeamOfYear.push({
            name: fullNameFromUrl(wikiUrl, playerName),
            wikipediaUrl: wikiUrl,
            position: currentPosition!,
            squadNumber: squadCounters[currentPosition!]++,
            club: extractClubFromCell(cells[k]),
          });
        }
      });
  });

  // Fallback: pitch diagram format (absolutely-positioned player divs inside a role="img" container)
  if (pfaTeamOfYear.length === 0) {
    const totyEl = $("#PFA_Team_of_the_Year").first();
    if (totyEl.length) {
      const totyHeading = totyEl.is("h1,h2,h3,h4,h5,h6")
        ? totyEl
        : totyEl.closest("h1,h2,h3,h4,h5,h6");
      const totyContainer =
        totyHeading.parent().is("div") &&
        (totyHeading.parent().attr("class") ?? "").includes("mw-heading")
          ? totyHeading.parent()
          : totyHeading;
      interface PitchPlayer {
        name: string;
        wikipediaUrl: string | null;
        top: number;
        left: number;
      }
      const pitchPlayers: PitchPlayer[] = [];
      const inferPositionFromPitch = (
        top: number,
        height: number,
      ): "GK" | "DF" | "MF" | "FW" => {
        const pct = top / height;
        if (pct > 0.73) return "GK";
        if (pct > 0.48) return "DF";
        if (pct > 0.23) return "MF";
        return "FW";
      };
      totyContainer.nextAll().each((_i, sib) => {
        if (pitchPlayers.length > 0) return false;
        const s = $(sib);
        if (
          (s.attr("class") ?? "").includes("mw-heading") ||
          s.is("h1,h2,h3,h4,h5,h6")
        )
          return false;
        const d = s.find('[role="img"]').first();
        if (!d.length) return;
        d.children("div[style]").each((_j, div) => {
          const style = $(div).attr("style") ?? "";
          const topMatch = style.match(/top:\s*([\d.]+)px/);
          const leftMatch = style.match(/left:\s*([\d.]+)px/);
          if (!topMatch || !leftMatch) return;
          const link = $(div).find('a[href^="/wiki/"]').first();
          if (!link.length) return;
          const href = link.attr("href") ?? "";
          if (href.includes(":")) return;
          const playerName = stripCitations(link.text().trim());
          if (!playerName) return;
          pitchPlayers.push({
            name: playerName,
            wikipediaUrl: `https://en.wikipedia.org${href}`,
            top: parseFloat(topMatch[1]),
            left: parseFloat(leftMatch[1]),
          });
        });
        if (pitchPlayers.length > 0) return false;
      });
      if (pitchPlayers.length > 0) {
        const groups: Record<"GK" | "DF" | "MF" | "FW", PitchPlayer[]> = {
          GK: [],
          DF: [],
          MF: [],
          FW: [],
        };
        for (const p of pitchPlayers)
          groups[inferPositionFromPitch(p.top, 265)].push(p);
        for (const pos of ["GK", "DF", "MF", "FW"] as const) {
          groups[pos].sort((a, b) => a.left - b.left);
          let sqNum = SQUAD_START[pos];
          for (const p of groups[pos]) {
            pfaTeamOfYear.push({
              name: fullNameFromUrl(p.wikipediaUrl, p.name),
              wikipediaUrl: p.wikipediaUrl,
              position: pos,
              squadNumber: sqNum++,
              club: null,
            });
          }
        }
      }
    }
  }

  return {
    name,
    topScorers,
    hatTricks,
    topAssists,
    playerOfSeason,
    managerOfSeason,
    pfaTeamOfYear,
  };
}

function findSectionText($: CheerioAPI, ...targets: string[]): string {
  const normalizedTargets = targets.map((t) => t.toLowerCase());
  let result = "";
  $("h2, h3, h4, h5").each((_, el) => {
    const headingText = $(el)
      .text()
      .trim()
      .toLowerCase()
      .replace(/[_\-]+/g, " ");
    if (!normalizedTargets.some((t) => headingText.includes(t))) return;
    const headingLevel =
      parseInt((el as unknown as { name: string }).name[1]) || 2;
    const heading = $(el);
    const container =
      heading.parent().is("div") &&
      (heading.parent().attr("class") ?? "").includes("mw-heading")
        ? heading.parent()
        : heading;
    const parts: string[] = [];
    container.nextAll().each((_, sib) => {
      const s = $(sib);
      const sibClass = s.attr("class") ?? "";
      if (sibClass.includes("mw-heading")) {
        // Stop at same/higher level section; skip sub-headings and continue
        const m = sibClass.match(/mw-heading(\d)/);
        if (!m || parseInt(m[1]) <= headingLevel) return false;
        return;
      }
      if (s.is("h1,h2,h3,h4,h5,h6")) {
        const node = s.get(0);
        const tagName =
          node && "name" in (node as object)
            ? (node as { name: string }).name
            : "h2";
        if ((parseInt(tagName[1]) || 2) <= headingLevel) return false;
        return;
      }
      if (s.is("p")) {
        const text = s.text().trim();
        if (text) parts.push(text);
      }
    });
    result = parts.join(" ");
    return false;
  });
  return result;
}

const POSITION_TERMS: { pattern: RegExp; name: string }[] = [
  { pattern: /\bfull[\s-]?back\b/i, name: "Full-back" },
  { pattern: /\bright[\s-]?wing[\s-]?back\b/i, name: "Right wing-back" },
  { pattern: /\bleft[\s-]?wing[\s-]?back\b/i, name: "Left wing-back" },
  { pattern: /\bright[\s-]?back\b/i, name: "Right back" },
  { pattern: /\bleft[\s-]?back\b/i, name: "Left back" },
  { pattern: /\bgoalkeeper\b/i, name: "Goalkeeper" },
  {
    pattern: /\bcentr[ae][\s-]?back\b|\bcentral[\s-]?defender\b|\bsweeper\b/i,
    name: "Centre-back",
  },
  {
    pattern: /\bdefensive[\s-]?midfield(?:er)?\b|\bholding[\s-]?midfield(?:er)?\b/i,
    name: "Defensive midfielder",
  },
  {
    pattern: /\battacking[\s-]?midfield(?:er)?\b|\btrequartista\b/i,
    name: "Attacking midfielder",
  },
  { pattern: /\bright[\s-]?wing(?:er)?\b/i, name: "Right winger" },
  { pattern: /\bleft[\s-]?wing(?:er)?\b/i, name: "Left winger" },
  {
    pattern:
      /\bwinger\b|\bon the wing\b|\bwide forward\b|\bwide midfielder\b|\bwide player\b/i,
    name: "Winger",
  },
  // "...his favoured central midfield position" — the -er is optional, and
  // leaving it required is what kept Garry Parker off the board.
  { pattern: /\bcentral[\s-]?midfield(?:er)?\b/i, name: "Central midfielder" },
  { pattern: /\bstrike[r]?\b|\bcentr[ae][\s-]?forward\b/i, name: "Striker" },
  { pattern: /\bsecond[\s-]?striker\b/i, name: "Second striker" },
  { pattern: /\bforward\b/i, name: "Forward" },
  { pattern: /\bmidfield(?:er)?\b/i, name: "Midfielder" },
];

/**
 * The position an article's PROSE gives its subject, when the infobox will not.
 *
 * Wikipedia's infobox position is one field, and for 385 players in this
 * database it holds the half of the pitch and nothing else: "Midfielder".
 * services/positions.ts rightly refuses to guess which kind — a holding
 * player on an attacking-midfielders board is a wrong answer printed as a
 * right one — so those players appear on no position board at all. The body
 * of the article usually knows. Garry Parker's says he "was moved into his
 * favoured central midfield position", three screens below the box.
 *
 * Three rules keep this from being the guesswork the infobox rule exists to
 * avoid.
 *
 * ONLY SENTENCES ABOUT HIM. An article is full of other people's positions —
 * the very sentence that places Parker also sells "England midfielder Neil
 * Webb" — so a sentence qualifies only if it names him or says "he".
 *
 * NEVER AN APPOSITION. "central midfielder Neil Webb" is Wikipedia naming
 * somebody else, and it sits inside a sentence about Parker. A phrase
 * followed by a capitalised name that is not his own is somebody else's job
 * title, so it is thrown away.
 *
 * NEVER ACROSS THE HALFWAY LINE. A refinement has to be the same kind of
 * thing the infobox already said: a "Midfielder" can turn out to be central,
 * defensive, attacking or wide, and cannot turn out to be a goalkeeper. A
 * tie between two readings is no answer, and no answer is the status quo.
 */
function proseAllows(infoboxPosition: string | null): ((name: string) => boolean) {
  const box = infoboxPosition ?? ''
  if (/defend|full[\s-]?back|wing[\s-]?back|\bback\b/i.test(box)) {
    return (n) => /back|centre-back/i.test(n)
  }
  if (/midfield/i.test(box)) {
    return (n) => /midfielder|winger/i.test(n)
  }
  if (/forward|striker/i.test(box)) {
    return (n) => /striker|winger/i.test(n)
  }
  if (/goal/i.test(box)) return (n) => /goalkeeper/i.test(n)
  // Nothing in the box to contradict, so nothing is out of bounds.
  return () => true
}

// The broad words are excluded deliberately: inferring "striker" from the
// word "forward" in a paragraph is the guess this whole mechanism avoids.
const PROSE_TERMS = POSITION_TERMS.filter(
  (t) => !['Forward', 'Midfielder', 'Full-back'].includes(t.name),
)

// What the prose does when it is telling you what somebody WAS, rather than
// mentioning in passing where he once played. "Regular" is deliberately not
// in here: "became a regular on the left wing" is exactly the passing
// mention this is meant to outrank.
const STRONG_CUE_BEFORE =
  /\b(?:favou?red|natural|preferred|played(?: mainly| mostly| primarily)? as|play as|deployed|redeployed|converted|operated|primarily|mainly|usually|normally|typically|position of|career as)\b[^.]{0,20}$/i
const STRONG_CUE_AFTER = /^\s+(?:position|role|berth)\b/i

/**
 * Does this text name him?
 *
 * Not `\b`, which is ASCII: "ș" is not a word character to it, so
 * `\bTamaș\b` matches nothing at all and every sentence about Gabriel Tamaș
 * failed the test. The boundary has to be "not a letter" in the Unicode
 * sense, or half the database is unreachable by its own surname.
 */
function namedIn(text: string, surname: string): boolean {
  const escaped = surname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<!\\p{L})${escaped}(?!\\p{L})`, 'iu').test(text)
}

export function positionFromProse(
  body: string,
  infoboxPosition: string | null,
  surname: string | null,
): string | null {
  const allowed = proseAllows(infoboxPosition)
  const last = (surname ?? '').trim()
  const tally = new Map<string, number>()

  for (const sentence of body.split(/(?<=[.!?])\s+/)) {
    // His sentence, or somebody else's. "He" is enough — an article's
    // pronouns belong to its subject.
    const aboutHim =
      (last.length > 2 && namedIn(sentence, last)) || /\b(he|his|him)\b/i.test(sentence)
    if (!aboutHim) continue

    for (const { pattern, name } of PROSE_TERMS) {
      if (!allowed(name)) continue
      const scan = new RegExp(pattern.source, 'gi')
      for (let m = scan.exec(sentence); m; m = scan.exec(sentence)) {
        const after = sentence.slice(m.index + m[0].length)
        // "central midfielder Neil Webb" — a job title attached to a name,
        // and the name is not his. Up to three words, because a full name
        // can be three long before his surname shows up.
        const apposition = after.match(/^\s+((?:\p{Lu}[\p{L}'’-]*\s*){1,3})/u)
        if (apposition && last && !namedIn(apposition[1], last)) continue
        // A sentence can mention two of these honestly. Parker "became a
        // regular on the left wing" at Forest one season and was moved to
        // "his favoured central midfield position" the next, and both are
        // true — so a phrase the prose presents as WHAT HE WAS outweighs one
        // that merely says where he turned out. Without this the two tie at
        // one apiece and the whole lookup gives up.
        const before = sentence.slice(Math.max(0, m.index - 40), m.index)
        const strong = STRONG_CUE_BEFORE.test(before) || STRONG_CUE_AFTER.test(after.slice(0, 24))
        tally.set(name, (tally.get(name) ?? 0) + (strong ? 3 : 1))
      }
    }
  }

  if (tally.size === 0) return null
  const ranked = [...tally].sort((a, b) => b[1] - a[1])
  // A tie is two readings of the same player and no way to choose. The
  // infobox's silence is more honest than a coin toss.
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) return null
  return ranked[0][0]
}

function extractPositionsFromText(text: string): string[] {
  const found: string[] = [];
  for (const { pattern, name } of POSITION_TERMS) {
    if (pattern.test(text) && !found.includes(name)) found.push(name);
  }
  return found;
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/**
 * The date in an infobox's death row, as precisely as the row gives it.
 *
 * Three spellings, because two different infobox templates reach this code
 * and one of them has two forms:
 *
 *   {{Infobox person}}   Died   <span class="dday deathdate">2012-07-12</span>
 *   {{Infobox football}}  Date of death   12 July 2012(2012-07-12) (aged 86)
 *   neither              Died   1998
 *
 * Returns "YYYY-MM-DD" when the row names a day and "YYYY" when it names
 * only a year. The caller must keep those apart: a year is enough to know a
 * man has died and not enough to say how old he was.
 *
 * `(aged 86)` is deliberately not read. It is the age on the day Wikipedia's
 * template rendered, computed from the same two dates we already have, and
 * trusting it would be trusting arithmetic we did not do over data we did.
 */
export function deathDateIn(value: cheerio.Cheerio<AnyNode>): string | null {
  // The microformat, where there is one: a machine-readable date put there
  // for exactly this purpose.
  const dday = value.find(".dday").text().trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(dday)) return dday;

  const text = stripCitations(value.text().replace(/\s+/g, " "));

  // The hidden ISO copy the football infobox emits beside the printed date.
  const iso = text.match(/\((\d{4}-\d{2}-\d{2})\)/);
  if (iso) return iso[1];

  // Printed only: "12 July 2012" or "July 12, 2012".
  const dmy = text.match(/\b(\d{1,2}) ([A-Za-z]+) (\d{4})\b/);
  const mdy = text.match(/\b([A-Za-z]+) (\d{1,2}),? (\d{4})\b/);
  const parts = dmy
    ? { d: dmy[1], month: dmy[2], y: dmy[3] }
    : mdy
      ? { d: mdy[2], month: mdy[1], y: mdy[3] }
      : null;
  if (parts) {
    const mi = MONTHS.indexOf(parts.month.toLowerCase());
    if (mi >= 0) {
      return `${parts.y}-${String(mi + 1).padStart(2, "0")}-${parts.d.padStart(2, "0")}`;
    }
  }

  // A bare year, which several older players' pages give and nothing else.
  // Matched last so it cannot steal the year out of a full date. Bounded
  // because "(aged 86)" and a shirt number are also digits, and 1850 is
  // before the game had a Football League to play in.
  const year = text.match(/\b(1[89]\d{2}|20\d{2})\b/);
  if (year && Number(year[1]) >= 1850) return year[1];

  return null;
}

function stripCitations(text: string): string {
  // Remove Wikipedia footnote markers: [1], [note 1], [a], etc.
  return text.replace(/\s*\[[^\]]*\]/g, "").trim();
}

// Read a table or infobox cell the way a reader sees it. Wikipedia breaks long
// names across two lines with <br>, and cheerio's .text() joins the halves with
// nothing at all — which is how "Tottenham Hotspur" and "Ukrainian Premier
// League" reached the database as "TottenhamHotspur" and "UkrainianPremier
// League", matching no club and no league anybody could name. A break is a
// space.
function cellText(el: cheerio.Cheerio<AnyNode>): string {
  const clone = el.clone();
  clone.find("style, script, sup").remove();
  clone.find("br").replaceWith(" ");
  return stripCitations(clone.text().replace(/\s+/g, " ").trim());
}

// "England U21", "Italy B", "France Olympic" — a national team that is not THE
// national team. Named once because two callers need it for opposite reasons:
// extractCountryFromTeam strips it to find the country, and the nationality
// rule below uses it to throw the row away.
const NOT_THE_SENIOR_SIDE = /\s+(U[-\s]?\d+|Under[-\s]?\d+|B|XI|Olympics?|Olympic\s+[Tt]eam)$/i;

function extractCountryFromTeam(team: string): string | null {
  const cleaned = stripCitations(team)
    .replace(/\s*\([^)]*\)\s*$/, "") // strip trailing parentheticals e.g. "(O.P.)", "(beach)"
    .replace(NOT_THE_SENIOR_SIDE, "")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeYears(raw: string): string {
  // Replace various dash-like characters with en-dash
  const years = raw.replace(/[-‒—]/g, "–").trim();
  // Wikipedia writes an unknown start year as four zeroes — "0000–2005" is
  // how a youth career that nobody has dated begins. Printing that on the
  // card would be worse than printing nothing, and it is a real fact: he was
  // there until 2005 and we do not know from when.
  return years.replace(/^0000(?=–)/, "");
}

function parseNumber(raw: string): number | null {
  // Strip parentheses (goals are shown as "(250)")
  const cleaned = raw.replace(/[()]/g, "").replace(/,/g, "").trim();
  // "−" (U+2212 minus sign) means unknown
  if (!cleaned || cleaned === "−" || cleaned === "-") return null;
  const n = parseInt(cleaned, 10);
  return isNaN(n) ? null : n;
}

// A number cell from the career-statistics table: strip footnote markers
// ("6[b]") and em/en dashes ("–" = not applicable) before parsing.
function parseStatCell(raw: string): number | null {
  return parseNumber(stripCitations(raw).replace(/[–—]/g, "-").trim());
}

interface GridCell {
  text: string;
  href: string | null;
  /**
   * The first link in the cell that a reader would call a link: one with text
   * of its own.
   *
   * `href` takes the first anchor of any kind, and in a squad table that is
   * routinely the wrong one — a flag icon is an anchor wrapped round an image
   * with no text, so a Player cell written "{{flagicon|ENG}} [[Ollie
   * Watkins]]" hands back the article on England. Requiring text skips every
   * flag, badge and kit icon without having to know what any of them are.
   */
  namedHref: string | null;
}

// Expand an HTML table into a dense 2D grid, honouring rowspan/colspan so every
// logical column lines up even when Club and Division cells span many rows.
function tableToGrid($: CheerioAPI, table: cheerio.Cheerio<AnyNode>): GridCell[][] {
  const grid: GridCell[][] = [];
  const occupied = new Map<number, { cell: GridCell; rowsLeft: number }>();
  for (const tr of table.find("tr").toArray()) {
    const row: GridCell[] = [];
    const carriedCols: number[] = [];
    for (const [col, o] of occupied) {
      row[col] = o.cell;
      carriedCols.push(col);
    }
    let col = 0;
    for (const td of $(tr).children("th, td").toArray()) {
      while (row[col] !== undefined || occupied.has(col)) col++;
      const $td = $(td);
      const colspan = Math.max(1, parseInt($td.attr("colspan") || "1", 10) || 1);
      const rowspan = Math.max(1, parseInt($td.attr("rowspan") || "1", 10) || 1);
      const text = cellText($td);
      const href = $td.find("a").first().attr("href") || null;
      const namedHref =
        $td
          .find("a")
          .toArray()
          .map((a) => $(a))
          .find(($a) => $a.text().trim() !== "")
          ?.attr("href") || null;
      const cell: GridCell = { text, href, namedHref };
      for (let k = 0; k < colspan; k++) {
        const c = col + k;
        row[c] = cell;
        if (rowspan > 1) occupied.set(c, { cell, rowsLeft: rowspan - 1 });
      }
      col += colspan;
    }
    grid.push(row);
    for (const c of carriedCols) {
      const o = occupied.get(c);
      if (!o) continue;
      o.rowsLeft -= 1;
      if (o.rowsLeft <= 0) occupied.delete(c);
    }
  }
  return grid;
}

// Parse the Wikipedia "Career statistics" club table into per-club-season league
// rows. Picks the club table (the one whose sub-header has a "Division" column),
// not the international (National team / Year) table. Returns [] when absent.
export function parseCareerStatistics($: CheerioAPI): LeagueStatRow[] {
  const tables = $("table.wikitable").toArray();
  for (const t of tables) {
    const grid = tableToGrid($, $(t));
    if (grid.length < 3) continue;

    // Locate the sub-header row. Most tables label it "Division", but plenty
    // (Granero, Riquelme) have no Division column at all and go straight to
    // Apps/Goals, so identify it by those instead.
    let subIdx = -1;
    for (let r = 0; r < Math.min(3, grid.length); r++) {
      const texts = grid[r].map((c) => c?.text ?? "");
      if (texts.some((t) => /^division$/i.test(t))) { subIdx = r; break; }
      if (texts.some((t) => /^apps$/i.test(t)) && texts.some((t) => /^goals$/i.test(t))) {
        subIdx = r;
        break;
      }
    }
    if (subIdx < 0) continue;
    const groupIdx = subIdx - 1 >= 0 ? subIdx - 1 : subIdx;

    const sub = grid[subIdx];
    const group = grid[groupIdx];
    const findCol = (pred: (top: string, bottom: string) => boolean): number => {
      const n = Math.max(group.length, sub.length);
      for (let c = 0; c < n; c++) {
        if (pred((group[c]?.text ?? ""), (sub[c]?.text ?? ""))) return c;
      }
      return -1;
    };

    const isClubHeader = (v: string) => /^(club|team)$/i.test(v);
    const clubCol = findCol((_t, b) => isClubHeader(b)) >= 0
      ? findCol((_t, b) => isClubHeader(b))
      : findCol((t) => isClubHeader(t));
    const seasonCol = findCol((t, b) => /^season$/i.test(t) || /^season$/i.test(b));
    const divCol = findCol((_t, b) => /^division$/i.test(b));
    if (clubCol < 0 || seasonCol < 0) continue;

    // With a Division column the league's Apps/Goals sit just after it;
    // without one, take the Apps/Goals belonging to the "League" group.
    let leagueAppsCol: number;
    let leagueGoalsCol: number;
    if (divCol >= 0) {
      leagueAppsCol = divCol + 1;
      leagueGoalsCol = divCol + 2;
    } else {
      leagueAppsCol = findCol((t, b) => /^league$/i.test(t) && /^apps$/i.test(b));
      leagueGoalsCol = findCol((t, b) => /^league$/i.test(t) && /^goals$/i.test(b));
      if (leagueAppsCol < 0 || leagueGoalsCol < 0) continue;
    }
    let totalAppsCol = findCol((t, b) => /^total$/i.test(t) && /^apps$/i.test(b));
    let totalGoalsCol = findCol((t, b) => /^total$/i.test(t) && /^goals$/i.test(b));
    if (totalAppsCol < 0 || totalGoalsCol < 0) {
      // Fall back to the last two columns.
      const ncols = Math.max(...grid.map((r) => r.length));
      totalGoalsCol = ncols - 1;
      totalAppsCol = ncols - 2;
    }

    // Some tables head the columns "Season | Club" but lay the rows out
    // club-first (Morten Gamst Pedersen). Trust the data: if the season column
    // holds no year while the club column does, they're the other way round.
    let clubIdx = clubCol;
    let seasonIdx = seasonCol;
    const firstData = grid[subIdx + 1];
    if (firstData) {
      const seasonish = (v?: string) => !!v && /\b(19|20)\d{2}\b/.test(v);
      if (!seasonish(firstData[seasonIdx]?.text) && seasonish(firstData[clubIdx]?.text)) {
        [clubIdx, seasonIdx] = [seasonIdx, clubIdx];
      }
    }

    const rows: LeagueStatRow[] = [];
    let sortOrder = 0;
    for (let r = subIdx + 1; r < grid.length; r++) {
      const row = grid[r];
      const clubRaw = row[clubIdx]?.text ?? "";
      const season = (row[seasonIdx]?.text ?? "").trim();
      // Skip subtotal / career-total / per-competition summary rows.
      if (!clubRaw || /total|career/i.test(clubRaw)) continue;
      if (!season || /total|career/i.test(season)) continue;
      if (!/\d/.test(season)) continue; // a real season always contains a year

      const isLoan = /\(loan\)/i.test(clubRaw) || /^\s*→/.test(clubRaw);
      const baseClub = normalizeClubAlias(
        clubRaw.replace(/^\s*→\s*/, "").replace(/\s*\(loan\)\s*$/i, "").trim(),
      );
      const club = isLoan ? `${baseClub} (loan)` : baseClub;
      const href = row[clubIdx]?.href ?? null;
      const clubWikiUrl = wikiArticleUrl(href);
      const division = divCol >= 0 ? ((row[divCol]?.text ?? "").trim() || null) : null;

      rows.push({
        sort_order: sortOrder++,
        club,
        club_wikipedia_url: clubWikiUrl,
        season,
        division,
        league: canonicalLeague(division),
        league_apps: parseStatCell(row[leagueAppsCol]?.text ?? ""),
        league_goals: parseStatCell(row[leagueGoalsCol]?.text ?? ""),
        total_apps: parseStatCell(row[totalAppsCol]?.text ?? ""),
        total_goals: parseStatCell(row[totalGoalsCol]?.text ?? ""),
      });
    }
    if (rows.length > 0) return rows;
  }
  // No per-season table — try the club-aggregate shape before giving up.
  return parseClubAggregateStats($);
}

// A second, simpler career-statistics shape used on many older and non-English
// articles: one row per CLUB with no Season or Division column, e.g.
//   Club | League matches | League goals | Total matches | Total goals
// There's no league to attribute, so `division` is left null — these rows still
// power club-based rounds, and the league-aware ones correctly ignore them.
function parseClubAggregateStats($: CheerioAPI): LeagueStatRow[] {
  for (const t of $("table.wikitable").toArray()) {
    const grid = tableToGrid($, $(t));
    if (grid.length < 2) continue;
    const head = grid[0];
    const text = (c?: GridCell) => (c?.text ?? "").toLowerCase();

    const clubCol = head.findIndex((c) => /^(club|team)$/i.test(c?.text ?? ""));
    const appsCol = head.findIndex((c) => /^league (matches|apps|appearances)$/i.test(c?.text ?? ""));
    const goalsCol = head.findIndex((c) => /^league goals$/i.test(c?.text ?? ""));
    if (clubCol < 0 || appsCol < 0 || goalsCol < 0) continue;

    const totalAppsCol = head.findIndex((c) => /^total (matches|apps|appearances)$/i.test(c?.text ?? ""));
    const totalGoalsCol = head.findIndex((c) => /^total goals$/i.test(c?.text ?? ""));

    const rows: LeagueStatRow[] = [];
    let sortOrder = 0;
    for (let r = 1; r < grid.length; r++) {
      const clubRaw = grid[r][clubCol]?.text ?? "";
      if (!clubRaw || /total|career/i.test(clubRaw)) continue;
      if (text(grid[r][clubCol]) === "club" || text(grid[r][clubCol]) === "team") continue;

      const isLoan = /\(loan\)/i.test(clubRaw);
      const base = normalizeClubAlias(clubRaw.replace(/\s*\(loan\)\s*$/i, "").trim());
      const href = grid[r][clubCol]?.href ?? null;
      rows.push({
        sort_order: sortOrder++,
        club: isLoan ? `${base} (loan)` : base,
        club_wikipedia_url: wikiArticleUrl(href),
        // No season or division in this shape — be honest about that rather
        // than inventing one.
        season: "",
        division: null,
        league: null,
        league_apps: parseStatCell(grid[r][appsCol]?.text ?? ""),
        league_goals: parseStatCell(grid[r][goalsCol]?.text ?? ""),
        total_apps: totalAppsCol >= 0 ? parseStatCell(grid[r][totalAppsCol]?.text ?? "") : null,
        total_goals: totalGoalsCol >= 0 ? parseStatCell(grid[r][totalGoalsCol]?.text ?? "") : null,
      });
    }
    if (rows.length > 0) return rows;
  }
  return [];
}

// One competition, several spellings. The club tables are written by hand by
// thousands of editors, so the same league arrives as "Premier League", "FA
// Premier League", "The Championship", "English Championship" and "EFL League
// One" — and a round that asks for exactly one of those strings silently drops
// everybody filed under another. Kevin Gallacher is the case that found it:
// 198 appearances and 55 goals for Coventry, Blackburn and Newcastle, all
// stored as "FA Premier League", so he was missing from "Premier League
// players named Kevin" where he belongs sixth.
//
// Clubs have had this since CLUB_ALIASES; this is its sibling for leagues.
// Only spelling is collapsed here. Where the canonical form is itself
// era-dependent the era stays a separate question — see FIRST_DIVISION below.
//
// The canonical spelling of each is the one the stored rows already use most,
// so the backfill rewrites the few and not the many; a tie is broken by the
// competition's own name.
//
// NOT HERE, deliberately: "Serie A" and "Série A" are different competitions
// in different countries, and so are Serie/Série B, C and D. Folding them
// would credit Brazilian league goals to Italy. Only the misaccented "Serié A"
// is mapped, and only because the single row under it is Zico's.
//
// Also not here: "National", "National Football League" and "Superliga" /
// "SuperLiga". Each spans more than one country in the stored rows — French
// Championnat National beside England's National League, the NASL beside both
// — so there is no one competition to fold them into. Left verbatim.
export const LEAGUE_ALIASES: Record<string, string> = {
  // England, senior
  "FA Premier League": "Premier League",
  "The Championship": "EFL Championship",
  "English Championship": "EFL Championship",
  "League Championship": "EFL Championship",
  "EFL League One": "League One",
  "Football League One": "League One",
  "EFL League Two": "League Two",
  // The names the competitions' own articles are filed under, which is how a
  // division cell's LINK spells them: "2010-11 Football League Championship".
  // Without these the link would read as a competition of its own and take
  // the cell's canonical name away from it. See seasonLeague.
  "Football League Championship": "EFL Championship",
  "Football League Two": "League Two",
  "National league": "National League",
  // England, "First Division" — the spelling only. Which competition that
  // name means depends on the season (top flight until 1991-92, second tier
  // after), and resolving that needs the club's country as well as its year,
  // which is why it lives in SQL: see migration 0082, and 0129 for these two
  // spellings. Every stored row under either is 1996-2003, so the backfill
  // sends them to the Championship, not to the top flight.
  "Football League First Division": "First Division",
  "English First Division": "First Division",
  // England, non-league. All of these drop or add the word "League" in the
  // middle of a name that has one.
  "Isthmian Premier Division": "Isthmian League Premier Division",
  "Southern Football League Premier Division": "Southern League Premier Division",
  "Southern Premier": "Southern League Premier",
  "Southern Premier Central": "Southern League Premier Central",
  "Southern Division One Central": "Southern League Division One Central",
  "Wessex Premier Division": "Wessex League Premier Division",
  "Eastern Counties Division One North": "Eastern Counties League Division One North",
  "North West Counties Football League Premier Division": "North West Counties League Premier Division",
  "West of Scotland First Division": "West of Scotland League First Division",
  // Elsewhere
  "1. Lig": "1.Lig",
  "Super Lig": "Süper Lig",
  "Argentine Primera Division": "Argentine Primera División",
  "Primera Divisíon": "Primera División",
  "Serié A": "Série A",
  "CFA2": "CFA 2",
  "Regionalliga - Süd": "Regionalliga Süd",
  "Serbian Superliga": "Serbian SuperLiga",
  "Slovak Superliga": "Slovak Super Liga",
  "Slovak First Football League": "Slovak First League",
  "J League": "J.League",
  "J. League Division 1": "J.League Division 1",
  "Football League (Greece)": "Football League Greece",
  "Hong Kong First Division": "Hong Kong First Division League",
  "UAE Pro-League": "UAE Pro League",
  "UAE League": "UAE Football League",
  "UAE First Division League": "UAE First Division",
};

// Light canonicalisation of a division/league name for grouping across seasons.
// Conservative: normalises a handful of well-known leagues, passes everything
// else through verbatim so games can decide how to group eras themselves.
const LEAGUE_CANON: { re: RegExp; name: string }[] = [
  { re: /^premier league$/i, name: "Premier League" },
  { re: /^(efl |football league )?championship$/i, name: "EFL Championship" },
  { re: /^serie a$/i, name: "Serie A" },
  { re: /^serie b$/i, name: "Serie B" },
  // NOT "Primera División": that's the name of the top flight in Argentina,
  // Chile, Peru, Colombia, Uruguay and more, so folding it into La Liga
  // credited South American league goals to Spain (Zanetti's Banfield seasons
  // showed up as La Liga goals). Left verbatim — it's genuinely ambiguous.
  { re: /^la ?liga$/i, name: "La Liga" },
  { re: /^(segunda división|segunda division|la liga 2)$/i, name: "Segunda División" },
  { re: /^(fußball-)?bundesliga$/i, name: "Bundesliga" },
  { re: /^2\.?\s*bundesliga$/i, name: "2. Bundesliga" },
  { re: /^ligue 1$/i, name: "Ligue 1" },
  { re: /^ligue 2$/i, name: "Ligue 2" },
  { re: /^eredivisie$/i, name: "Eredivisie" },
  { re: /^primeira liga$/i, name: "Primeira Liga" },
  { re: /^scottish premiership$|^scottish premier league$/i, name: "Scottish Premiership" },
];

export function canonicalLeague(division: string | null): string | null {
  if (!division) return null;
  // Spelling first, so "FA Premier League" reaches the canon list as the name
  // the canon list knows.
  const d = LEAGUE_ALIASES[division.trim()] ?? division.trim();
  for (const { re, name } of LEAGUE_CANON) if (re.test(d)) return name;
  return d;
}

export interface ClubKitColours {
  home_body: string | null
  home_leftarm: string | null
  home_rightarm: string | null
  home_shorts: string | null
  home_socks: string | null
  home_pattern: string | null  // 'stripes'|'hoops'|'halves'|'sash'|'sleeves'|'band'|'check'|'penguin'|null
}

/**
 * Classify a pattern from its Wikipedia template name.
 * Only matches old-style generic filenames — returns null for modern
 * season-specific names like "_celtic2627h" so the caller can fetch the SVG.
 */
function classifyPattern(raw: string): string | null {
  const val = raw.toLowerCase()
  if (/stripe|pinstripe/.test(val)) return 'stripes'
  if (/hoop|ring/.test(val)) return 'hoops'
  if (/half|halv|\bleft\b|\bright\b/.test(val)) return 'halves'
  if (/diagonal|sash/.test(val)) return 'sash'
  if (/\bband\b/.test(val)) return 'band'
  if (/quarter|check|bloc/.test(val)) return 'check'
  if (/centre|center|centreline|panel/.test(val)) return 'penguin'
  return null  // unknown — caller should fetch the SVG
}

function normHex(h: string): string {
  const c = h.replace('#', '').toUpperCase()
  return c.length === 3 ? c[0] + c[0] + c[1] + c[1] + c[2] + c[2] : c
}

/**
 * Fetch the Wikimedia Commons kit body PNG for a given pattern_b1 value,
 * parse the PNG binary to extract the colour palette and pixel layout, and
 * return the secondary colour and pattern type.
 *
 * Modern Wikipedia kit templates use season-specific filenames like
 * "_celtic2627h" which map to Kit_body_celtic2627h.png on Commons.
 *
 * We look up the direct CDN URL via the Commons imageinfo API, then:
 *  1. Parse the PNG PLTE chunk (indexed-colour PNGs) for palette colours.
 *  2. Decompress IDAT and sample the centre column / centre row to determine
 *     whether colours alternate horizontally (hoops) or vertically (stripes).
 *  3. Filter out the body colour and white to find the secondary colour.
 */
async function fetchPatternPng(
  rawPattern: string,
  bodyHex: string
): Promise<{ pattern: string | null; secondary: string | null }> {
  const name     = rawPattern.replace(/^_/, '').replace(/\.[^.]+$/, '')
  const fileName = `Kit_body_${name}.png`
  const bodyNorm = normHex(bodyHex)
  const { inflateSync } = await import('zlib')

  // ── 1. Resolve direct CDN URL via Commons imageinfo API ───────────────────
  let pngUrl: string | null = null
  try {
    const apiRes = await fetch(
      `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent('File:' + fileName)}&prop=imageinfo&iiprop=url&format=json`,
      { headers: { 'User-Agent': WIKI_USER_AGENT } }
    )
    if (apiRes.ok) {
      const apiData = await apiRes.json() as { query?: { pages?: Record<string, { imageinfo?: { url: string }[] }> } }
      const pages = apiData.query?.pages ?? {}
      const page  = Object.values(pages)[0]
      pngUrl = page?.imageinfo?.[0]?.url ?? null
    }
  } catch { /* fall through */ }

  if (!pngUrl) return { pattern: null, secondary: null }

  // ── 2. Fetch the PNG binary ────────────────────────────────────────────────
  let buf: Buffer
  try {
    const pngRes = await fetch(pngUrl, { headers: { 'User-Agent': WIKI_USER_AGENT } })
    if (!pngRes.ok) return { pattern: null, secondary: null }
    buf = Buffer.from(await pngRes.arrayBuffer())
  } catch {
    return { pattern: null, secondary: null }
  }

  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (!PNG_SIG.every((b, i) => buf[i] === b)) return { pattern: null, secondary: null }

  // ── 3. Parse PNG chunks ───────────────────────────────────────────────────
  let width = 0, height = 0, colorType = 0
  const palette: [number, number, number][] = []
  const idatParts: Buffer[] = []
  let tRNS: number[] | null = null

  let pos = 8
  while (pos + 12 <= buf.length) {
    const len  = buf.readUInt32BE(pos)
    const type = buf.slice(pos + 4, pos + 8).toString('ascii')
    const data = buf.slice(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width     = data.readUInt32BE(0)
      height    = data.readUInt32BE(4)
      colorType = data[9]
    } else if (type === 'PLTE') {
      for (let i = 0; i + 2 < data.length; i += 3) palette.push([data[i], data[i + 1], data[i + 2]])
    } else if (type === 'tRNS') {
      tRNS = [...data]
    } else if (type === 'IDAT') {
      idatParts.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + len
  }

  if (width === 0 || height === 0 || idatParts.length === 0) return { pattern: null, secondary: null }

  // ── 4. Decompress IDAT and apply PNG filters ──────────────────────────────
  let rawPixelRows: number[][] | null = null  // one entry per row: array of palette indices or channel bytes
  try {
    const compressed = Buffer.concat(idatParts)
    const raw        = inflateSync(compressed)

    // bytes-per-pixel: indexed=1, RGB=3, RGBA=4
    const bpp = colorType === 3 ? 1 : colorType === 2 ? 3 : colorType === 6 ? 4 : 1
    const stride = width * bpp

    let rawPos  = 0
    const rows: number[][] = []
    let prevRow = new Array<number>(stride).fill(0)

    for (let y = 0; y < height && rawPos + 1 + stride <= raw.length; y++) {
      const filter  = raw[rawPos++]
      const rowBytes = [...raw.slice(rawPos, rawPos + stride)]
      rawPos += stride

      const cur = new Array<number>(stride)
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? cur[x - bpp] : 0
        const b = prevRow[x]
        const c = x >= bpp ? prevRow[x - bpp] : 0
        let v: number
        switch (filter) {
          case 0: v = rowBytes[x]; break
          case 1: v = (rowBytes[x] + a) & 0xFF; break
          case 2: v = (rowBytes[x] + b) & 0xFF; break
          case 3: v = (rowBytes[x] + Math.floor((a + b) / 2)) & 0xFF; break
          case 4: {
            const p = a + b - c
            const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
            v = (rowBytes[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xFF
            break
          }
          default: v = rowBytes[x]
        }
        cur[x] = v
      }
      rows.push(cur)
      prevRow = cur
    }
    rawPixelRows = rows
  } catch { /* will fall back to palette-only analysis */ }

  // Helper: pixel index → hex colour (handles indexed and RGB)
  const rowToHexAt = (row: number[] | undefined, x: number): string | null => {
    if (!row) return null
    if (colorType === 3) {
      const idx = row[x]
      if (idx >= palette.length) return null
      if (tRNS && (tRNS[idx] ?? 255) < 128) return null  // transparent
      const [r, g, b] = palette[idx]
      return (r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0')).toUpperCase()
    }
    if (colorType === 2) {
      const [r, g, b] = [row[x * 3], row[x * 3 + 1], row[x * 3 + 2]]
      return (r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0')).toUpperCase()
    }
    if (colorType === 6) {
      if (row[x * 4 + 3] < 128) return null  // transparent
      const [r, g, b] = [row[x * 4], row[x * 4 + 1], row[x * 4 + 2]]
      return (r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0')).toUpperCase()
    }
    return null
  }

  // ── 5. Find secondary colour ──────────────────────────────────────────────
  const colorFreq = new Map<string, number>()
  if (rawPixelRows) {
    for (const row of rawPixelRows) {
      for (let x = 0; x < width; x++) {
        const hex = rowToHexAt(row, x)
        if (hex && hex !== bodyNorm && hex !== 'FFFFFF') colorFreq.set(hex, (colorFreq.get(hex) ?? 0) + 1)
      }
    }
  } else if (colorType === 3 && palette.length > 0) {
    // palette-only fallback (no pixel data)
    palette.forEach(([r, g, b], i) => {
      if (tRNS && (tRNS[i] ?? 255) < 128) return
      const hex = (r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0')).toUpperCase()
      if (hex !== bodyNorm && hex !== 'FFFFFF') colorFreq.set(hex, (colorFreq.get(hex) ?? 0) + 1)
    })
  }

  if (colorFreq.size === 0) return { pattern: null, secondary: null }

  const secondary = [...colorFreq.entries()].sort((a, b) => b[1] - a[1])[0][0]

  // ── 6. Classify pattern from pixel transitions ────────────────────────────
  let pattern: string | null = null
  if (rawPixelRows && width > 0 && height > 0) {
    const cx = Math.floor(width / 2)
    const cy = Math.floor(height / 2)

    // Count how many times the colour changes along the centre column (vertical scan)
    let vertTransitions = 0
    let prevVert: string | null = null
    for (const row of rawPixelRows) {
      const hex = rowToHexAt(row, cx)
      if (hex && hex !== prevVert) { if (prevVert !== null) vertTransitions++; prevVert = hex }
    }

    // Count transitions along the centre row (horizontal scan)
    const midRow = rawPixelRows[cy]
    let horzTransitions = 0
    let prevHorz: string | null = null
    for (let x = 0; x < width; x++) {
      const hex = rowToHexAt(midRow, x)
      if (hex && hex !== prevHorz) { if (prevHorz !== null) horzTransitions++; prevHorz = hex }
    }

    if (vertTransitions >= 3)      pattern = 'hoops'    // many row-changes = horizontal bands
    else if (horzTransitions >= 3) pattern = 'stripes'  // many column-changes = vertical stripes
    else if (vertTransitions >= 1 && horzTransitions <= 1) pattern = 'band'    // one horizontal band
    else if (horzTransitions >= 1 && vertTransitions <= 1) pattern = 'penguin' // one vertical panel
    else if (vertTransitions === 1 || horzTransitions === 1) pattern = 'halves'
    // sash would require diagonal path detection — leave as null for now
  }

  return { pattern, secondary }
}

export async function scrapeClubKitColours(wikiUrl: string): Promise<ClubKitColours> {
  const title = wikiUrl.split('/wiki/')[1]
  if (!title) throw new Error(`Invalid Wikipedia URL: ${wikiUrl}`)

  const apiUrl = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(decodeURIComponent(title))}&prop=wikitext&format=json`
  const res = await fetch(apiUrl, { headers: { 'User-Agent': WIKI_USER_AGENT } })
  if (!res.ok) throw new Error(`Wikipedia API error: ${res.status}`)

  const data = await res.json() as { parse?: { wikitext?: { '*': string } } }
  const wikitext = data.parse?.wikitext?.['*'] ?? ''

  function getHex(field: string): string | null {
    const match = wikitext.match(new RegExp(`\\|\\s*${field}\\s*=\\s*#?([a-fA-F0-9]{3,6})`))
    if (!match) return null
    const hex = match[1].toUpperCase()
    return hex.length === 3
      ? hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
      : hex
  }

  function getRawPattern(field: string): string | null {
    const match = wikitext.match(new RegExp(`\\|\\s*${field}\\s*=\\s*([^|\\n\\r}]+)`))
    return match ? match[1].trim() : null
  }

  // ── Base colours from wikitext ─────────────────────────────────────────────
  const home_body     = getHex('body1')
  const home_rightarm = getHex('rightarm1')
  const home_shorts   = getHex('shorts1')
  const home_socks    = getHex('socks1')
  let   home_leftarm  = getHex('leftarm1')

  // ── Pattern detection ──────────────────────────────────────────────────────
  // Modern Wikipedia pages use season-specific filenames like "_celtic2627h"
  // instead of generic "_hoops". classifyPattern handles old-style names; for
  // everything else we fetch the actual SVG from Wikimedia Commons.
  const rawPattern = getRawPattern('pattern_b1') ?? null
  let home_pattern = rawPattern ? classifyPattern(rawPattern) : null

  if (rawPattern && home_body) {
    const needsSecondary = !home_leftarm || home_leftarm === home_body
    const needsPattern   = home_pattern === null

    if (needsSecondary || needsPattern) {
      // Small polite delay before the extra request
      await new Promise(resolve => setTimeout(resolve, 300))
      const { pattern: pngPattern, secondary: pngSecondary } = await fetchPatternPng(rawPattern, home_body)

      if (needsPattern && pngPattern)     home_pattern = pngPattern
      if (needsSecondary && pngSecondary) home_leftarm = pngSecondary
    }
  }

  // ── Fallback: differing arm colour with no explicit body pattern → sleeves ──
  if (!home_pattern && home_body && home_leftarm && home_leftarm !== home_body) {
    home_pattern = 'sleeves'
  }

  return { home_body, home_leftarm, home_rightarm, home_shorts, home_socks, home_pattern }
}

// ── Ballon d'Or scraper ────────────────────────────────────────────────────────

export interface BallonDorScrapeResult {
  year: number
  players: {
    rank: number
    name: string
    nationality: string | null
    club: string
    points: number | null
    wikipedia_url: string | null
  }[]
}

export async function scrapeBallonDorPage(url: string): Promise<BallonDorScrapeResult> {
  if (!url.includes('wikipedia.org/wiki/')) {
    throw new Error('URL must be a Wikipedia article URL')
  }

  const res = await fetch(url, {
    headers: { 'User-Agent': WIKI_USER_AGENT },
  })
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`)

  const html = await res.text()
  const $ = cheerio.load(html)

  // Extract year from page title
  const titleText = $('#firstHeading').text().trim()
  const yearMatch = titleText.match(/\b(\d{4})\b/)
  if (!yearMatch) throw new Error(`Could not determine year from page title: "${titleText}"`)
  const year = parseInt(yearMatch[1], 10)

  // Find the main voting/results table — look for wikitable with "Rank" and "Name"/"Player" headers
  let votingTable: ReturnType<typeof $> | null = null
  $('table.wikitable').each((_i, tbl) => {
    if (votingTable) return false
    const headerText = $(tbl).find('th').map((_j, th) => $(th).text().trim().toLowerCase()).toArray().join(' ')
    if ((headerText.includes('rank') || headerText.includes('#')) &&
        (headerText.includes('name') || headerText.includes('player'))) {
      votingTable = $(tbl)
      return false
    }
  })

  if (!votingTable) throw new Error('Could not find voting table on Ballon d\'Or page')

  const table = votingTable as ReturnType<typeof $>

  // Detect column indices
  const [rankIdx, playerIdx, nationalityIdx, clubIdx, pointsIdx] = detectColumns(
    $,
    table,
    'rank',
    'player',
    'nationality',
    'club',
    'points',
  )

  // Expand rowspans for correct cell indexing
  const grid = expandTableRowspans($, table)

  const players: BallonDorScrapeResult['players'] = []
  let skippedHeader = false

  for (const row of grid) {
    if (row.length < 2) continue

    // Skip header rows (cells that are <th> elements)
    const firstCell = row[0]
    if (firstCell && $(firstCell).is('th')) continue

    // Skip separator/spacer rows
    if (!firstCell) continue

    // After first non-header row we're in data
    skippedHeader = true

    // Extract rank
    const rIdx = rankIdx >= 0 ? rankIdx : 0
    const rankRaw = row[rIdx] ? stripCitations($(row[rIdx]!).text().trim()) : ''
    const rank = parseInt(rankRaw.replace(/[^\d]/g, '')) || 0
    if (rank === 0 && skippedHeader) continue // blank or non-numeric row

    // Extract player name — prefer first wiki link in the player cell
    const pIdx = playerIdx >= 0 ? playerIdx : 1
    const playerCell = row[pIdx]
    if (!playerCell) continue
    const playerCellEl = $(playerCell)
    const nameLink = playerCellEl.find('a').filter((_k, a) => {
      const href = $(a).attr('href') ?? ''
      return href.startsWith('/wiki/') && !href.includes(':') && $(a).text().trim().length > 0
    }).first()
    const name = nameLink.length
      ? stripCitations(nameLink.text().trim())
      : stripCitations(playerCellEl.text().trim())
    if (!name) continue
    const nameLinkHref = nameLink.attr('href') ?? ''
    const wikipedia_url = nameLinkHref.startsWith('/wiki/')
      ? `https://en.wikipedia.org${nameLinkHref}`
      : null

    // Extract nationality — use first flag icon alt text; fall back to first line of cell text
    let nationality: string | null = null
    if (nationalityIdx >= 0 && row[nationalityIdx]) {
      const natCell = $(row[nationalityIdx]!)
      const flagAlt = natCell.find('.flagicon img, .flag-icon img').first().attr('alt')?.trim()
      if (flagAlt) {
        nationality = flagAlt
      } else {
        // Some pages list multiple nationalities as plain text; take only the first
        const raw = stripCitations(natCell.text().trim())
        nationality = raw.split(/[\n/]+/)[0].trim() || null
      }
    }

    // Extract club — may have <br> separating multiple clubs
    let club = ''
    if (clubIdx >= 0 && row[clubIdx]) {
      const clubCell = $(row[clubIdx]!).clone()
      clubCell.find('br').replaceWith(' / ')
      club = stripCitations(clubCell.text().trim())
        .split(/\s*\/\s*/)
        .map(c => normalizeClubAlias(c.trim()))
        .filter(Boolean)
        .join(' / ')
    } else {
      club = ''
    }
    if (!club) club = 'Unknown'

    // Extract points / percentage
    let points: number | null = null
    if (pointsIdx >= 0 && row[pointsIdx]) {
      const ptsRaw = stripCitations($(row[pointsIdx]!).text().trim())
      const ptsNum = parseFloat(ptsRaw.replace(/[^0-9.]/g, ''))
      if (!isNaN(ptsNum)) points = ptsNum
    }

    players.push({ rank, name, nationality, club, points, wikipedia_url })
  }

  if (players.length === 0) throw new Error('No players found in Ballon d\'Or table')

  return { year, players }
}

// ── World Cup Squads scraper ──────────────────────────────────────────────────

export interface WorldCupSquadScrapeResult {
  year: number
  squads: {
    team: string
    players: {
      shirt_number: number | null
      position: string | null
      name: string
      club: string
      wikipedia_url: string | null
    }[]
  }[]
}

export async function scrapeWorldCupSquadsPage(url: string): Promise<WorldCupSquadScrapeResult> {
  if (!url.includes('wikipedia.org/wiki/')) {
    throw new Error('URL must be a Wikipedia article URL')
  }

  const res = await fetch(url, {
    headers: { 'User-Agent': WIKI_USER_AGENT },
  })
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`)

  const html = await res.text()
  const $ = cheerio.load(html)

  const titleText = $('#firstHeading').text().trim()
  const yearMatch = titleText.match(/\b(\d{4})\b/)
  if (!yearMatch) throw new Error(`Could not determine year from page title: "${titleText}"`)
  const year = parseInt(yearMatch[1], 10)

  const squads: WorldCupSquadScrapeResult['squads'] = []

  $('table.wikitable').each((_i, tbl) => {
    const table = $(tbl)

    // Find the nearest preceding team heading (h3/h4) — may be inside a div.mw-heading wrapper
    let teamName = ''
    let cur = $(tbl).prev()
    while (cur.length && !teamName) {
      // Check if this sibling IS a heading or CONTAINS one (handles div.mw-heading wrappers)
      const headingEl = cur.is('h3, h4') ? cur : cur.find('h3, h4').last()
      if (headingEl.length) {
        const candidate = headingEl.text()
          .replace(/\[.*?\]/g, '')   // strip [edit] etc
          .trim()
        if (candidate) teamName = candidate
      }
      if (!teamName) cur = cur.prev()
    }
    if (!teamName) return

    // Detect columns: shirt number, position, player name, club
    const [noIdx, posIdx, playerIdx, clubIdx] = detectColumns(
      $, table, 'no', 'pos', 'player', 'club'
    )

    // Must have at least a player column
    if (playerIdx < 0) return

    const grid = expandTableRowspans($, table)
    const players: WorldCupSquadScrapeResult['squads'][0]['players'] = []

    for (const row of grid) {
      if (row.length < 2) continue
      const firstCell = row[0]
      if (firstCell && $(firstCell).is('th')) continue
      if (!firstCell) continue

      // Extract position — must be GK/DF/MF/FW
      // Wikipedia uses a hidden sort-key span (e.g. <span style="display:none">1</span>GK)
      // so we strip hidden elements before reading the text
      let position: string | null = null
      if (posIdx >= 0 && row[posIdx]) {
        const posCell = $(row[posIdx]!).clone()
        posCell.find('[style*="display:none"]').remove()
        const posText = stripCitations(posCell.text().trim()).toUpperCase()
        if (['GK', 'DF', 'MF', 'FW'].includes(posText)) {
          position = posText
        } else {
          continue // not a player data row
        }
      }

      // Extract player name + wikipedia_url
      const pIdx = playerIdx >= 0 ? playerIdx : 1
      const playerCell = row[pIdx]
      if (!playerCell) continue
      const playerCellEl = $(playerCell)
      const nameLink = playerCellEl.find('a').filter((_k, a) => {
        const href = $(a).attr('href') ?? ''
        return href.startsWith('/wiki/') && !href.includes(':') && $(a).text().trim().length > 0
      }).first()
      const name = nameLink.length
        ? stripCitations(nameLink.text().trim())
        : stripCitations(playerCellEl.text().trim())
      if (!name) continue
      const nameLinkHref = nameLink.attr('href') ?? ''
      const wikipedia_url = nameLinkHref.startsWith('/wiki/')
        ? `https://en.wikipedia.org${nameLinkHref}`
        : null

      // Extract shirt number
      let shirt_number: number | null = null
      if (noIdx >= 0 && row[noIdx]) {
        const noRaw = stripCitations($(row[noIdx]!).text().trim())
        const n = parseInt(noRaw.replace(/\D/g, ''))
        if (!isNaN(n)) shirt_number = n
      }

      // Extract club
      let club = 'Unknown'
      if (clubIdx >= 0 && row[clubIdx]) {
        const clubCell = $(row[clubIdx]!).clone()
        clubCell.find('br').replaceWith(' / ')
        const raw = stripCitations(clubCell.text().trim())
          .split(/\s*\/\s*/)[0]
          .trim()
        club = normalizeClubAlias(raw) || 'Unknown'
      }

      players.push({ shirt_number, position, name, club, wikipedia_url })
    }

    // Only include squads that look like real national team squads
    if (players.length >= 10) {
      squads.push({ team: teamName, players })
    }
  })

  if (squads.length === 0) throw new Error('No squads found on this page')

  return { year, squads }
}

// ── Transfer History (transfermarkt) ────────────────────────────────────────
// Scrapes a league-season transfers page, e.g.
// https://www.transfermarkt.com/laliga/transfers/wettbewerb/ES1/saison_id/1997
// Each club box has an "In" (arrivals) and "Out" (departures) table; a transfer
// appears in both the buying club's In and the selling club's Out, so we dedupe.

export interface TransfermarktTransfer {
  player_name: string
  nationality: string | null
  position: 'GK' | 'DF' | 'MF' | 'FW' | null
  from_club: string
  to_club: string
  fee_text: string
  fee_value: number | null
}

export interface TransfermarktScrapeResult {
  league: string
  league_code: string
  season_id: number
  season_label: string
  source_url: string
  transfers: TransfermarktTransfer[]
}

function tmAbbrevPosition(pos: string | null): 'GK' | 'DF' | 'MF' | 'FW' | null {
  if (!pos) return null
  const s = pos.toLowerCase()
  if (s.includes('keeper')) return 'GK'
  // Check midfield first so "Attacking Midfield" / "Defensive Midfield" don't
  // fall through to the FW ("attack") or DF ("defen…") checks below.
  if (s.includes('midfield')) return 'MF'
  if (s.includes('back') || s.includes('defender') || s.includes('sweeper') || s.includes('libero')) return 'DF'
  if (s.includes('striker') || s.includes('forward') || s.includes('winger') || s.includes('attack')) return 'FW'
  return null
}

// Parse a transfermarkt fee string to a € integer. Loans / free / unknown → null
// (so they sort to the bottom). Keeps the raw text separately for display.
export function parseTransferFee(feeText: string): number | null {
  const t = feeText.toLowerCase().trim()
  if (!t || t === '?' || t === '-' || t === '–') return null
  if (t.includes('loan') || t.includes('free') || t.includes('draft') || t.includes('end of')) return null
  const m = t.match(/([\d.,]+)\s*(bn|m|k|th\.?)?/)
  if (!m) return null
  const num = parseFloat(m[1].replace(/,/g, ''))
  if (Number.isNaN(num)) return null
  const unit = m[2]
  if (unit === 'bn') return Math.round(num * 1_000_000_000)
  if (unit === 'm') return Math.round(num * 1_000_000)
  if (unit === 'k' || (unit && unit.startsWith('th'))) return Math.round(num * 1_000)
  return Math.round(num)
}

export async function scrapeTransfermarktTransfers(url: string): Promise<TransfermarktScrapeResult> {
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml',
    },
  })
  if (!res.ok) {
    throw new Error(`Transfermarkt returned ${res.status}. The page may be rate-limited or blocked.`)
  }
  const html = await res.text()
  const $ = cheerio.load(html)

  const league =
    $('.data-header__headline-wrapper').first().text().replace(/\s+/g, ' ').trim() ||
    ($('title').first().text().split(' - ')[0] || '').trim() ||
    'League'

  const seasonMatch = url.match(/saison_id\/(\d+)/)
  const season_id = seasonMatch ? parseInt(seasonMatch[1], 10) : 0
  const codeMatch = url.match(/wettbewerb\/([A-Za-z0-9]+)/)
  const league_code = codeMatch ? codeMatch[1] : ''
  const season_label = season_id
    ? `${season_id}/${String((season_id + 1) % 100).padStart(2, '0')}`
    : ''

  const byKey = new Map<string, TransfermarktTransfer>()

  $('.content-box-headline[id]').each((_i, headlineEl) => {
    const $headline = $(headlineEl)
    const id = $headline.attr('id') ?? ''
    if (!/^to-/.test(id)) return
    const thisClub = $headline.text().replace(/\s+/g, ' ').trim()
    if (!thisClub) return

    const $box = $headline.closest('.box')
    $box.find('table').each((_j, tableEl) => {
      const $table = $(tableEl)
      const dir = $table.find('thead th').first().text().trim().toLowerCase()
      const isArrival = dir === 'in'
      const isDeparture = dir === 'out'
      if (!isArrival && !isDeparture) return

      $table.find('tbody > tr').each((_k, trEl) => {
        const $tr = $(trEl)
        const cells = $tr.children('td')
        const $nameAnchor = $tr.find('a[href*="/profil/spieler/"]').first()
        if ($nameAnchor.length === 0) return // skip placeholder / total rows
        const player_name = ($nameAnchor.attr('title') || $nameAnchor.text()).replace(/\s+/g, ' ').trim()
        const idMatch = ($nameAnchor.attr('href') ?? '').match(/\/spieler\/(\d+)/)
        const playerId = idMatch ? idMatch[1] : player_name

        const nationality = $tr.find('td.nat-transfer-cell img').first().attr('title')?.trim() || null
        const position = tmAbbrevPosition($tr.find('td.pos-transfer-cell').first().text().trim() || null)

        const $clubCell = $tr.find('td.verein-flagge-transfer-cell').first()
        const counterClub =
          ($clubCell.find('a').first().attr('title') || $clubCell.text()).replace(/\s+/g, ' ').trim()
        if (!counterClub) return

        const fee_text = $(cells[cells.length - 1]).text().replace(/\s+/g, ' ').trim()
        const fee_value = parseTransferFee(fee_text)

        const from_club = isArrival ? counterClub : thisClub
        const to_club = isArrival ? thisClub : counterClub

        const key = `${playerId}|${fee_text}`
        if (!byKey.has(key)) {
          byKey.set(key, { player_name, nationality, position, from_club, to_club, fee_text, fee_value })
        }
      })
    })
  })

  const transfers = [...byKey.values()].sort((a, b) => {
    const av = a.fee_value ?? -1
    const bv = b.fee_value ?? -1
    return bv - av
  })

  if (transfers.length === 0) {
    throw new Error('No transfers found on this page — the structure may have changed or the page was blocked.')
  }

  return { league, league_code, season_id, season_label, source_url: url, transfers }
}

// ── Transfermarkt "transfer records" (record signings) ──────────────────────
export interface RecordSigning {
  player_name: string
  nationality: string | null
  position: 'GK' | 'DF' | 'MF' | 'FW' | null
  from_club: string
  fee_text: string
  fee_value: number | null
  season_label: string
}

export interface RecordSigningsScrapeResult {
  club: string
  transfermarkt_id: string | null
  source_url: string
  signings: RecordSigning[]
}

// "26/27" → "2026/2027", "99/00" → "1999/2000". Seasons >= 90 are 1900s.
function expandSeason(raw: string): string {
  const m = raw.match(/(\d{2})\/(\d{2})/)
  if (!m) return raw.trim()
  const yy = parseInt(m[1], 10)
  const start = yy >= 90 ? 1900 + yy : 2000 + yy
  return `${start}/${start + 1}`
}

// Scrape a club's Transfermarkt "transferrekorde" page — its most-expensive
// arrivals (record signings), already ranked by fee. Returns the top signings
// with the club they left, fee and season.
export async function scrapeTransfermarktRecordSignings(
  url: string,
): Promise<RecordSigningsScrapeResult> {
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) {
    throw new Error(`Transfermarkt returned ${res.status}. The page may be rate-limited or blocked.`)
  }
  const html = await res.text()
  const $ = cheerio.load(html)

  const club =
    $('.data-header__headline-wrapper').first().text().replace(/\s+/g, ' ').trim() ||
    ($('title').first().text().split(' - ')[0] || '').trim() ||
    'Club'
  const idMatch = url.match(/\/verein\/(\d+)/)
  const transfermarkt_id = idMatch ? idMatch[1] : null

  const signings: RecordSigning[] = []
  const $table = $('table.items').first()
  $table.children('tbody').children('tr').each((_i, trEl) => {
    const $tr = $(trEl)
    const tds = $tr.children('td')
    if (tds.length < 6) return

    const $name = $tr.find('a[href*="/profil/spieler/"]').first()
    if ($name.length === 0) return
    const player_name = ($name.attr('title') || $name.text()).replace(/\s+/g, ' ').trim()
    if (!player_name) return

    const position = tmAbbrevPosition(
      $tr.find('table.inline-table tr').eq(1).find('td').first().text().trim() || null,
    )
    const nationality = $tr.find('img.flaggenrahmen').first().attr('title')?.trim() || null

    // Columns: # | Player | Age | Nat | Season | Left | Fee
    const season_label = expandSeason($(tds[tds.length - 3]).text().replace(/\s+/g, ' ').trim())
    const $left = $(tds[tds.length - 2])
    const from_club = (
      $left.find('a[href*="/verein/"]').first().attr('title') ||
      $left.find('img').first().attr('title') ||
      $left.text()
    ).replace(/\s+/g, ' ').trim()
    const fee_text = $(tds[tds.length - 1]).text().replace(/\s+/g, ' ').trim()
    const fee_value = parseTransferFee(fee_text)

    signings.push({ player_name, nationality, position, from_club, fee_text, fee_value, season_label })
  })

  if (signings.length === 0) {
    throw new Error('No signings found on this page — the structure may have changed or the page was blocked.')
  }

  // Already ranked by fee on the page; keep that order, top 10.
  return { club, transfermarkt_id, source_url: url, signings: signings.slice(0, 10) }
}

// Record Sales scrapes a club's record departures (…/rekordabgaenge/…). The page
// layout is identical to record signings — same table, same second-to-last club
// column (here the buying club) — so the parser is reused verbatim.
export const scrapeTransfermarktRecordSales = scrapeTransfermarktRecordSignings

export interface ClubSeasonRow {
  season: string
  season_year: number
  division_raw: string
  league: string
}

// The five leagues we build Tenable rounds from, as the seasons pages spell
// them. Continental pages write the competition out in full ("Serie A", "La
// Liga", "Bundesliga"), so those are unambiguous. English pages abbreviate, and
// "Prem"/"Premier League" is the one genuine collision: Scotland's top flight
// was also called the Premier League from 1998 to 2013, so the caller has to
// vouch for the club being English before we accept it.
// The English competition names another country's league also answers to. A
// club we cannot vouch is English matching one of these word for word is a
// coincidence, not a match, and must not be stored as the English
// competition; and where the cell links somewhere, the link may take the name
// back (see seasonLeague).
//
// It reaches past the three leagues the veto started with because the lower
// names collide just as hard. Dunfermline Athletic's cells say "League One"
// and link nowhere, so nothing but this list stands between four Scottish
// seasons and the English third tier — which League One is, and which the
// rounds ask about now.
const ENGLISH_ONLY_LEAGUE_NAMES = [
  'Premier League',
  'EFL Championship',
  'First Division',
  'Second Division',
  'Third Division',
  'Fourth Division',
  'League One',
  'League Two',
]

const SEASON_DIVISION_CANON: { re: RegExp; name: string; englishOnly?: boolean }[] = [
  { re: /^prem(ier\s*league)?$/i, name: 'Premier League', englishOnly: true },
  { re: /^serie\s*a$/i, name: 'Serie A' },
  { re: /^la\s*liga$/i, name: 'La Liga' },
  { re: /^(fu(ß|ss)ball-)?bundesliga$/i, name: 'Bundesliga' },
  { re: /^ligue\s*1$/i, name: 'Ligue 1' },
]

/**
 * Which country's abbreviations a seasons page may be read with.
 *
 * Only the countries whose pages abbreviate need naming. Continental pages
 * that write the competition out in full ("Serie A", "La Liga") are
 * unambiguous and need no vouching at all.
 */
export type ClubCountry = 'england' | 'germany' | null

// German seasons pages abbreviate at least as hard as English ones, and
// NOTHING here matched them. Schalke's page says "BL", Hamburg's says "BL" and
// "2.BL", Frankfurt's says "1. BL", and Augsburg's column is a bare tier
// number. All of it was stored verbatim, and a club_seasons row holding "BL"
// is worse than no row at all: CLUB_SEASON_LEAGUE suppresses its
// career-statistics branch for any club-season that already has a non-null
// league, so the wrong name actively switched off the path that would have
// got it right from another player's table.
//
// What it cost: Niels Oude Kamphuis has no career statistics of his own — his
// article has no such table, only an infobox — so his 134 Schalke appearances
// depended entirely on resolving "BL", and he was missing from Dutch
// Bundesliga rounds despite 146 appearances in the competition.
//
// Every entry is year-gated, because a tier is not a competition. German
// football's top flight was the Oberliga before 1963, the second tier was the
// Regionalliga before 1974, and the third was a patchwork until the 3. Liga
// was founded in 2008. A bare "1" on a page covering the 1950s means Oberliga,
// and mapping it to Bundesliga would invent appearances in a competition that
// did not exist.
// English seasons pages do the same thing, and nothing here read it either.
// "List of Coventry City F.C. seasons" has a Tier column — a bare 1, 2, 3 or
// 4 — so every one of its 108 seasons was stored under a league called "1" or
// "2", which no round has ever heard of.
//
// What it cost, the same way the German gap cost Oude Kamphuis: Youssef Chippo
// has no career-statistics table, only an infobox, so his two Premier League
// seasons at Coventry rested entirely on reading that column. They resolved to
// nothing, and he had no Premier League record at all — not a near miss on
// "Moroccan Premier League players", simply absent.
//
// Year-gated throughout, because a tier is not a competition and English
// football renamed all four of them. Tier 1 was the First Division until the
// Premier League broke away in 1992-93, which moved every tier below it down a
// name; the second tier was then called the First Division until 2004-05, and
// this codebase stores that competition as EFL Championship — the same rule
// the "Div 1" branch below already applies, and the one migration 0082 used.
//
// Tiers 3 and 4 are mapped from 1958 only. Before that the third tier was two
// regional divisions, Third Division North and South, and there was no fourth
// at all; a bare "3" on a 1930s row cannot be turned into a competition and is
// left as it is. Neither tier is a league we build rounds from — they are
// mapped so the row says something true, not because a round reads it.
const ENGLISH_TIER_CANON: { tier: string; name: string; from: number; to: number }[] = [
  { tier: '1', name: 'First Division', from: 0, to: 1991 },
  { tier: '1', name: 'Premier League', from: 1992, to: 9999 },
  { tier: '2', name: 'Second Division', from: 0, to: 1991 },
  { tier: '2', name: 'EFL Championship', from: 1992, to: 9999 },
  { tier: '3', name: 'Third Division', from: 1958, to: 1991 },
  { tier: '3', name: 'Second Division', from: 1992, to: 2003 },
  { tier: '3', name: 'League One', from: 2004, to: 9999 },
  { tier: '4', name: 'Fourth Division', from: 1958, to: 1991 },
  { tier: '4', name: 'Third Division', from: 1992, to: 2003 },
  { tier: '4', name: 'League Two', from: 2004, to: 9999 },
]

const GERMAN_DIVISION_CANON: { re: RegExp; name: string; from: number }[] = [
  // "BL", "1.BL", "1. BL" — and the bare tier number, which is what a column
  // headed "Tier" holds.
  { re: /^(1\s*\.?\s*)?BL$/i, name: 'Bundesliga', from: 1963 },
  { re: /^1$/, name: 'Bundesliga', from: 1963 },
  { re: /^2\s*\.?\s*BL$/i, name: '2. Bundesliga', from: 1974 },
  { re: /^2$/, name: '2. Bundesliga', from: 1974 },
  { re: /^3\s*\.?\s*(BL|Liga)$/i, name: '3. Liga', from: 2008 },
  { re: /^3$/, name: '3. Liga', from: 2008 },
]

// Seasons tables decorate the division cell with promotion/relegation arrows
// and a bracketed tier ("Div 1 (1)", "Champ ↑"). Strip the decoration so the
// competition name is all that's left; tableToGrid has already removed the
// footnote markers along with the <sup> elements.
//
// The tier is written as a ROMAN numeral on some pages and an Arabic one on
// others, and only the Arabic form was handled. Valencia's seasons list says
// "La Liga (I)" and Bochum's says "Bundesliga (I)", so neither matched its
// canon entry and both were stored under the decorated name. Nothing joins
// them to the league rounds after that: Amedeo Carboni played 245 La Liga
// games for Valencia and was not an answer to "Italy La Liga players".
export function cleanDivisionCell(raw: string): string {
  return raw
    .replace(/[↑↓▲▼†‡§*]/g, '')
    .replace(/\((\d+|[ivx]+|tier\s*\d+)\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The competition a season belongs to, from an already-cleaned division cell.
 *
 * Returns the canonical name for the leagues we build rounds from, and the
 * cell's own text otherwise — never null, so a caller testing whether a spell
 * stayed in one league can still see the seasons that fell outside them.
 *
 * `country` vouches for where the club plays, which is needed for the pages
 * that abbreviate: England's, to tell its competitions from the ones elsewhere
 * that share their names, and Germany's, to read "BL" and a bare tier number
 * as the competitions they stand for.
 *
 * Its own function so the rules can be tested without a scrape; the loop that
 * calls it has an HTML table in front of it and cannot be.
 */
export function seasonLeague(
  divisionRaw: string,
  year: number,
  country: ClubCountry,
  linked: string | null = null,
): string {
  const fromCell = seasonLeagueFromCell(divisionRaw, year, country)
  if (!linked) return fromCell

  // The words in a division cell and the article it links to can disagree,
  // and the link is the one that names a competition without ambiguity.
  // Shakhtar Donetsk's cells say "Premier League" and link to the Ukrainian
  // Premier League; Partick Thistle's say "First Division" and Falkirk's say
  // "League One", both linking to Scotland's.
  //
  // Reading the words alone filed all three clubs' whole histories under
  // England's competitions, and the guard meant to stop exactly that — asking
  // whether the club is English — is answered out of the same colliding
  // names, so one stray "Premier League" row in one player's career table
  // vouched for the club and switched the guard off. What it cost: Matuzalem
  // has no career-statistics table, so his spells are placed by club_seasons
  // and nothing else, and his 25 goals for Shakhtar put him eleventh on
  // "Brazilian Premier League players (most goals)" — a near miss in a
  // competition he never played in.
  //
  // Only a cell that reads as one of the shared names is overruled, and only
  // by a link that names a different competition. Everywhere else the cell is
  // what the page says and still wins, so a page that links its division
  // column to the club's own season article, or links nothing at all, reads
  // exactly as it did before.
  if (!ENGLISH_ONLY_LEAGUE_NAMES.includes(fromCell)) return fromCell
  const fromLink = LEAGUE_ALIASES[linked] ?? linked
  return fromLink === fromCell ? fromCell : fromLink
}

/**
 * The competition a division cell links to, when the link names one.
 *
 * Returns null for a link that names something else — a club's own season
 * article is the common case — so the caller falls back to the cell's words.
 */
export function linkedDivision(href: string | null | undefined): string | null {
  if (!href) return null
  const slug = href.split('/wiki/')[1]
  if (!slug) return null
  let title: string
  try {
    title = decodeURIComponent(slug.split('#')[0])
  } catch {
    // A stray % is not percent-encoding; take the slug as written.
    title = slug.split('#')[0]
  }
  title = title.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  // "2008-09 Ukrainian Premier League" names one season of the competition,
  // not the competition, and the year in front of it would stop every name
  // from matching.
  title = title.replace(/^\d{4}(\s*[-\u2013\u2014]\s*\d{2,4})?\s+/, '')
  // A link to the club's own season article says nothing about the division.
  if (/\bseasons?\b/i.test(title)) return null
  return title || null
}

function seasonLeagueFromCell(divisionRaw: string, year: number, country: ClubCountry): string {
  const isEnglish = country === 'england'

  // German pages abbreviate too, and a tier number only names a competition
  // once that competition exists — hence the year on every entry. Checked
  // before the shared canon because nothing in that list can match these
  // strings anyway, and after it the raw text would already have won.
  if (country === 'germany') {
    const german = GERMAN_DIVISION_CANON.find(
      (c) => c.re.test(divisionRaw) && year >= c.from,
    )
    if (german) return german.name
  }

  // English pages abbreviate, and "Div 1" means two different competitions:
  // the top flight until 1991-92, then the second tier (today's Championship)
  // once the Premier League broke away. Resolve it the same way migration
  // 0082 resolves the career-statistics rows.
  if (isEnglish) {
    const tier = ENGLISH_TIER_CANON.find(
      (t) => t.tier === divisionRaw.trim() && year >= t.from && year <= t.to,
    )
    if (tier) return tier.name

    const english = /^div(ision)?\s*1$/i.test(divisionRaw)
      ? year <= 1991
        ? 'First Division'
        : year <= 2003
          ? 'EFL Championship'
          : null
      : /^(c?champ(ionship)?|chmp|cha|efl championship)$/i.test(divisionRaw)
        ? 'EFL Championship'
        // "League 1", "Lge 1", "L1", "Lg1", "FL1", "EFL One", "One". The
        // competition has only existed since 2004, and only an English club
        // gets here: Alloa's "L1" is Scottish and Dijon's is Ligue 1. Swansea's
        // 2007-08 was stored as "League 1", which cost Ferrie Bodde his 33
        // League One games. See migration 0147.
        : year >= 2004 &&
            /^((efl|football)\s*)?(league|lge|lg|l|fl)\s*(1|one)$|^(efl\s*)?one$/i.test(divisionRaw)
          ? 'League One'
          : year >= 1992 && /^(pl|bpremier league)$/i.test(divisionRaw)
            ? 'Premier League'
            : null
    if (english) return english
  }

  const hit = SEASON_DIVISION_CANON.find((c) => c.re.test(divisionRaw))
  // A vetoed match can't fall back to the raw text: Scotland's top flight was
  // spelt "Premier League" too, so the raw string would collide with the
  // canonical name we just refused to give it. Qualify it instead.
  if (hit) return !hit.englishOnly || isEnglish ? hit.name : `${divisionRaw} (non-English)`

  // The same collision reaches the no-hit branch, and stripping the Roman
  // tier marker in cleanDivisionCell is what exposed it. Brann's cell reads
  // "First Division (VI)" — the sixth tier of Norwegian football — and that
  // now cleans down to "First Division", which is the name England's second
  // tier answers to in ALLOWED_LEAGUES. No canon entry matches it, so it
  // would be stored verbatim and put Brann's players in English rounds.
  // Spelling is collapsed before the English-only veto rather than after it,
  // so a foreign page spelling an English competition's name still gets
  // qualified instead of slipping through under the canonical string.
  const named = LEAGUE_ALIASES[divisionRaw] ?? divisionRaw
  if (!isEnglish && ENGLISH_ONLY_LEAGUE_NAMES.includes(named)) {
    return `${named} (non-English)`
  }
  return named
}

/**
 * Whether a header cell names the column the division is in.
 *
 * A seasons page is only readable if this column is found, and when it is not
 * the whole table is skipped and the club ends up with no seasons at all —
 * which is indistinguishable from a club that has no seasons article, so
 * nothing complains.
 *
 * "List of Middlesbrough F.C. seasons" heads it "Div (Level)", and nothing
 * here matched that. Boro therefore had not one season on record, and the cost
 * lands on the players whose article has no career-statistics table of their
 * own: their spells are placed in a league by club_seasons and nothing else.
 * Joseph-Désiré Job is ranked second on "Cameroonian Premier League players"
 * off six years at Middlesbrough, and his clue card could not tell the room
 * which club that was.
 *
 * The parenthetical is spelled out rather than wildcarded. A column headed
 * "Div (Level)" is the division; a column headed "League (goals)" is not, and
 * accepting anything in brackets would take it.
 */
export function isDivisionHeader(text: string): boolean {
  return /^(div(ision)?|league|tier|competition)(\s*\(\s*(level|tier)s?\s*\))?$/i.test(
    text.trim(),
  )
}

/**
 * Which division a club played in each season, from its "List of <club>
 * seasons" page. Returns one row per season, with `league` set to the canonical
 * name for the five leagues we build rounds from and to the raw division text
 * otherwise — never null, so a caller testing whether a spell stayed in one
 * league can still see the seasons that fell outside those five.
 *
 * `country` vouches for where the club plays, which is what lets an
 * abbreviated division cell be read: the English Premier League from the
 * Scottish one, and Germany's "BL" and bare tier numbers at all.
 */
export async function scrapeClubSeasons(
  wikiUrl: string,
  country: ClubCountry,
): Promise<ClubSeasonRow[]> {
  const title = wikiUrl.split('/wiki/')[1]
  if (!title) throw new Error(`Invalid Wikipedia URL: ${wikiUrl}`)

  const pageUrl = `https://en.wikipedia.org/wiki/List_of_${decodeURIComponent(title)}_seasons`
  const res = await fetch(pageUrl, { headers: { 'User-Agent': WIKI_USER_AGENT } })
  // Plenty of clubs simply have no seasons article — that's not an error.
  if (res.status === 404) return []
  if (!res.ok) throw new Error(`Wikipedia error ${res.status} for ${pageUrl}`)

  const $ = cheerio.load(await res.text())

  let best: ClubSeasonRow[] = []
  $('table.wikitable').each((_, table) => {
    const grid = tableToGrid($, $(table))
    if (grid.length < 2) return

    // Header cells can be split over two rows when columns are grouped (the
    // Forest page nests Pld/W/D/L under a "League" heading), which shifts the
    // division column, so look for the labels across the first two rows rather
    // than assuming row 0.
    let seasonCol = -1
    let divCol = -1
    for (const row of grid.slice(0, 2)) {
      row.forEach((cell, i) => {
        const t = cell?.text?.trim() ?? ''
        if (seasonCol < 0 && /^season$/i.test(t)) seasonCol = i
        if (divCol < 0 && isDivisionHeader(t)) divCol = i
      })
    }
    if (seasonCol < 0 || divCol < 0) return

    const rows: ClubSeasonRow[] = []
    for (const row of grid.slice(1)) {
      const season = row[seasonCol]?.text?.trim() ?? ''
      const year = parseInt(season.slice(0, 4), 10)
      if (!/^\d{4}/.test(season) || isNaN(year)) continue

      const divCell = row[divCol]
      const division_raw = cleanDivisionCell(divCell?.text ?? '')
      if (!division_raw || /^(n\/a|—|-|all)$/i.test(division_raw)) continue
      // Wartime and similar gaps put a whole sentence in the division cell.
      if (division_raw.length > 40) continue

      rows.push({
        season,
        season_year: year,
        division_raw,
        // namedHref first: a cell can carry a bare reference or flag link
        // before the one whose words are the division.
        league: seasonLeague(
          division_raw,
          year,
          country,
          linkedDivision(divCell?.namedHref ?? divCell?.href),
        ),
      })
    }
    // Some pages carry a second, smaller table (top scorers, honours); keep the
    // one that actually looks like the season-by-season record.
    if (rows.length > best.length) best = rows
  })

  return best
}

// ── Squad numbers ───────────────────────────────────────────────────────────

export interface SquadNumberRow {
  number: number
  player_name: string
  /**
   * The player's Wikipedia article, percent-encoded — the spelling
   * `footballers` overwhelmingly stores.
   */
  player_url: string | null
  /**
   * The same article in raw unicode, or null when that is the same string.
   *
   * A squad page's href gives "/wiki/Jhon_Durán" and we store him as
   * "Jhon_Dur%C3%A1n", so one spelling alone links roughly two names in three
   * for a sport this full of accents. See wikiUrlVariants, which learned the
   * same lesson from a duplicated Lothar Matthäus.
   */
  player_url_alt: string | null
}

/**
 * The two spellings a Wikipedia article URL comes in, percent-encoded first.
 *
 * `alt` is null when the title is plain ASCII and the two forms are the same
 * string, so a caller can store it without inventing a duplicate.
 */
export function wikiUrlSpellings(
  url: string,
): { url: string; alt: string | null } {
  const [base, slug] = url.split('/wiki/')
  if (!slug) return { url, alt: null }
  let decoded = slug
  try {
    decoded = decodeURIComponent(slug)
  } catch {
    // A stray % is not percent-encoding; take the slug as written.
  }
  // %2F stays a slash: a subpage title is a path, not an escaped character.
  const encoded = encodeURIComponent(decoded).replace(/%2F/gi, '/')
  const raw = `${base}/wiki/${decoded}`
  const canonical = `${base}/wiki/${encoded}`
  return { url: canonical, alt: raw === canonical ? null : raw }
}

/**
 * How Wikipedia writes the season that began in `year`.
 *
 * "2023–24", with an en dash, except where the second year ends in 00 and the
 * abbreviation would read "2000–00" — those seasons are spelled out in full.
 */
export function seasonLabel(year: number): string {
  const next = year + 1
  return next % 100 === 0
    ? `${year}–${next}`
    : `${year}–${String(next % 100).padStart(2, '0')}`
}

/**
 * Whether a header cell names the column a squad number is in.
 *
 * Both of the layouts below head it "No.", so this is deliberately tight: a
 * squad table is full of numeric columns — apps, goals, starts, rank — and a
 * loose match would hand back a player's appearance count as his shirt.
 */
function isSquadNumberHeader(text: string): boolean {
  return /^(no\.?|number|squad no\.?|shirt no\.?|#)$/i.test(text.trim())
}

function isPlayerHeader(text: string): boolean {
  return /^(player|name)$/i.test(text.trim())
}

/**
 * The player's name, with the squad table's annotations taken off.
 *
 * Squad tables append the player's current situation to his name — "Marlon
 * Harewood (on loan to Wolverhampton Wanderers)", "(captain)", "(vice-captain)"
 * — and that trailing clause is not part of anybody's name. It only matters
 * for the rows that resolve to no article, since a row with one takes its
 * display name from our own record instead; those are exactly the rows with
 * nothing else to fall back on.
 */
export function cleanSquadPlayerName(raw: string): string {
  return raw
    .replace(/\s*\((?:on loan|loan|captain|vice-captain|c|vc)\b[^)]*\)/gi, '')
    .replace(/\s*\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Every shirt number a club handed out in one season, from that season's own
 * Wikipedia article.
 *
 * This is the only place the number lives. A player's own article carries a
 * `clubnumber` for the club he is at right now and nothing for any spell
 * before it, so "who wore the Villa 9 before Durán" cannot be answered by
 * reading players at all — it has to be read club by club, season by season.
 *
 * Two layouts, thirty years apart, and the parser does not care which it got
 * because both render a table whose header says "No." and "Player":
 *
 *   - Older seasons use the {{fs player}} template, which comes out as
 *     `table.wikitable.football-squad`.
 *   - Newer ones drop the template and write an "Appearances" wikitable with
 *     a squad-number column.
 *
 * Returns every table that matches, merged, because a season article routinely
 * carries the first-team squad and then the appearance record separately, and
 * a player who left in January is often in only one of them. Returns [] for a
 * season with no article, which is not an error — plenty of club-seasons have
 * never been written up.
 */
export async function scrapeSquadNumbers(
  clubWikiUrl: string,
  year: number,
): Promise<SquadNumberRow[]> {
  const title = clubWikiUrl.split('/wiki/')[1]
  if (!title) throw new Error(`Invalid Wikipedia URL: ${clubWikiUrl}`)

  const pageUrl =
    `https://en.wikipedia.org/wiki/${encodeURIComponent(
      `${seasonLabel(year)} ${decodeURIComponent(title)} season`.replace(/ /g, '_'),
    )}`
  const res = await fetch(pageUrl, { headers: { 'User-Agent': WIKI_USER_AGENT } })
  if (res.status === 404) return []
  if (!res.ok) throw new Error(`Wikipedia error ${res.status} for ${pageUrl}`)

  const $ = cheerio.load(await res.text())

  // Keyed by number AND player: a shirt changes hands mid-season often enough
  // (a January signing takes the number of the man he replaced) that keying on
  // the number alone would silently drop one of them.
  const found = new Map<string, SquadNumberRow>()

  $('table.wikitable').each((_, table) => {
    const grid = tableToGrid($, $(table))
    if (grid.length < 2) return

    // Same two-row header scan as the seasons page: an Appearances table nests
    // Apps/Starts under each competition, which pushes the real labels down.
    let numCol = -1
    let playerCol = -1
    for (const row of grid.slice(0, 2)) {
      row.forEach((cell, i) => {
        const t = cell?.text?.trim() ?? ''
        if (numCol < 0 && isSquadNumberHeader(t)) numCol = i
        if (playerCol < 0 && isPlayerHeader(t)) playerCol = i
      })
    }
    if (numCol < 0 || playerCol < 0) return

    for (const row of grid.slice(1)) {
      const raw = (row[numCol]?.text ?? '').trim()
      // Squad numbers run 1–99. Anything else is a rank column that happened
      // to be headed "No.", or a footnote marker, or an empty cell.
      if (!/^\d{1,2}$/.test(raw)) continue
      const number = parseInt(raw, 10)
      if (number < 1 || number > 99) continue

      const cell = row[playerCol]
      const player_name = cleanSquadPlayerName(cell?.text ?? '')
      if (!player_name || player_name.length > 60) continue

      const href = cell?.namedHref ?? null
      const spellings = href?.includes('/wiki/')
        ? wikiUrlSpellings(
          `https://en.wikipedia.org/wiki/${href.split('/wiki/')[1].split('#')[0]}`,
        )
        : { url: null, alt: null }

      found.set(`${number}:${spellings.url ?? player_name}`, {
        number,
        player_name,
        player_url: spellings.url,
        player_url_alt: spellings.alt,
      })
    }
  })

  return [...found.values()]
}

/**
 * Follow redirects for many articles at once.
 *
 * The API resolves fifty titles a request, so two thousand clubs cost forty
 * requests rather than two thousand. Returns only the entries that actually
 * moved; a title that is already canonical, or that no longer exists, is
 * absent rather than mapped to itself.
 */
export async function resolveWikiUrls(
  urls: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const byTitle = new Map<string, string>()
  for (const u of urls) {
    const slug = u.split('/wiki/')[1]
    if (!slug) continue
    let decoded = slug
    try {
      decoded = decodeURIComponent(slug)
    } catch {
      // A stray % is not percent-encoding; take the slug as written.
    }
    byTitle.set(decoded.replace(/_/g, ' '), u)
  }

  const titles = [...byTitle.keys()]
  for (let i = 0; i < titles.length; i += 50) {
    const batch = titles.slice(i, i + 50)
    const api =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${
        encodeURIComponent(batch.join('|'))
      }&redirects=1&format=json`
    let data: {
      query?: {
        normalized?: { from: string; to: string }[]
        redirects?: { from: string; to: string }[]
        pages?: Record<string, { title?: string; missing?: string }>
      }
    }
    try {
      const res = await fetch(api, { headers: { 'User-Agent': WIKI_USER_AGENT } })
      if (!res.ok) continue
      data = await res.json() as typeof data
    } catch {
      continue
    }

    const hop = new Map<string, string>()
    for (const n of data.query?.normalized ?? []) hop.set(n.from, n.to)
    for (const r of data.query?.redirects ?? []) hop.set(r.from, r.to)
    const live = new Set(
      Object.values(data.query?.pages ?? {})
        .filter((pg) => pg.missing === undefined && pg.title)
        .map((pg) => pg.title!),
    )

    for (const from of batch) {
      // Normalisation and redirects can chain; the cap is paranoia about a
      // redirect loop, which Wikipedia does occasionally have.
      let to = from
      for (let k = 0; k < 5; k++) {
        const next = hop.get(to)
        if (!next || next === to) break
        to = next
      }
      if (to === from || !live.has(to)) continue
      const original = byTitle.get(from)
      if (!original) continue
      out.set(
        original,
        `https://en.wikipedia.org/wiki/${encodeURIComponent(to.replace(/ /g, '_'))}`,
      )
    }

    await new Promise<void>((r) => setTimeout(r, 300))
  }
  return out
}

/**
 * The article a club URL actually leads to, following redirects.
 *
 * Season pages are addressed by the club's canonical title — "2023–24
 * Liverpool F.C. season" — and the URL we hold for a club is not reliably
 * that title. Several of the biggest clubs in the database are stored with a
 * truncated one: "Liverpool_F.C" with no closing dot, "West_Ham_United" with
 * no suffix at all. Both open the club's own article perfectly well, because
 * Wikipedia redirects them, and both build a season title that is a 404.
 *
 * That failure is silent by design — a club with no season article is the
 * ordinary case, so a 404 is not an error — which is how Liverpool, Spurs,
 * West Ham and Leeds came to have no squad numbers at all while the crawl
 * reported every one of their thirty-odd seasons as fetched without incident.
 *
 * Resolved once per club by the crawl, never per season.
 */
export async function resolveWikiUrl(url: string): Promise<string> {
  const title = url.split('/wiki/')[1]
  if (!title) return url
  const api =
    `https://en.wikipedia.org/w/api.php?action=query&titles=${
      encodeURIComponent(decodeURIComponent(title))
    }&redirects=1&format=json`
  try {
    const res = await fetch(api, { headers: { 'User-Agent': WIKI_USER_AGENT } })
    if (!res.ok) return url
    const data = await res.json() as {
      query?: { pages?: Record<string, { title?: string; missing?: string }> }
    }
    const page = Object.values(data.query?.pages ?? {})[0]
    if (!page?.title || page.missing !== undefined) return url
    return `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`
  } catch {
    // The crawl is worth attempting with what we were given.
    return url
  }
}
