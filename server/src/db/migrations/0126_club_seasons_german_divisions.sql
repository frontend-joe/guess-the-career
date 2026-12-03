-- German seasons pages abbreviate, and nothing canonicalised the abbreviations.
--
-- Schalke's "List of FC Schalke 04 seasons" writes the division as "BL",
-- Hamburg's as "BL" and "2.BL", Frankfurt's as "1. BL", and Augsburg's column
-- is a bare tier number. seasonLeague had no pattern for any of them, so the
-- raw cell was stored as the league — and "BL" is not in ALLOWED_LEAGUES, so
-- every one of those seasons fell out of the Bundesliga rounds.
--
-- That alone would only be a gap. What made it a defect is CLUB_SEASON_LEAGUE
-- in services/tenable.ts: it suppresses its career-statistics branch for any
-- club-season that already has a non-null club_seasons league. A row saying
-- "BL" is non-null, so its presence switched OFF the fallback that would have
-- read "Bundesliga" off another player's table and got the season right. The
-- wrong answer was outranking the right one.
--
-- Niels Oude Kamphuis is the case that found it. His article has no career
-- statistics table at all — only an infobox — so his 134 Schalke appearances
-- had nothing but club_seasons to resolve them, and he was absent from
-- "Dutch Bundesliga players (most appearances)" despite 146 appearances in
-- the competition, which would have placed him fifth.
--
-- This repairs the rows already stored. services/scraper.ts fixes the scrape
-- that writes new ones; the duplication is deliberate and bounded, the same
-- way migration 0082 restated the Div 1 rule in SQL rather than leaving the
-- history wrong until every page happened to be scraped again.

-- German clubs only, decided the way isGermanClub decides it: a club whose
-- players' career statistics name a German competition. A bare "1" is a tier
-- on any country's page and means Bundesliga on no other.
--
-- Spelt out at each statement rather than gathered into a temporary table,
-- because the runner wraps a whole migration in one transaction and a temp
-- table outlives the statement that made it.

-- Every rule is year-gated, because a tier is not a competition: the top
-- flight was the Oberliga before the Bundesliga was founded in 1963, the
-- second tier was the Regionalliga before 1974, and the third was a patchwork
-- until the 3. Liga arrived in 2008. Mapping a 1950s "1" to the Bundesliga
-- would invent appearances in a competition that did not yet exist.
UPDATE club_seasons SET league = 'Bundesliga'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE COALESCE(league, division) IN
      ('Bundesliga', '2. Bundesliga', '3. Liga', 'Regionalliga', 'Oberliga')
  )
  AND season_year >= 1963
  AND (division_raw IN ('BL', '1BL', '1', '1.BL', '1. BL', '1 .BL')
       OR REPLACE(division_raw, ' ', '') IN ('BL', '1.BL', '1BL'))
  AND league <> 'Bundesliga';

UPDATE club_seasons SET league = '2. Bundesliga'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE COALESCE(league, division) IN
      ('Bundesliga', '2. Bundesliga', '3. Liga', 'Regionalliga', 'Oberliga')
  )
  AND season_year >= 1974
  AND (division_raw = '2'
       OR REPLACE(division_raw, ' ', '') IN ('2.BL', '2BL'))
  AND league <> '2. Bundesliga';

UPDATE club_seasons SET league = '3. Liga'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE COALESCE(league, division) IN
      ('Bundesliga', '2. Bundesliga', '3. Liga', 'Regionalliga', 'Oberliga')
  )
  AND season_year >= 2008
  AND (division_raw = '3'
       OR REPLACE(division_raw, ' ', '') IN ('3.BL', '3BL', '3.Liga'))
  AND league <> '3. Liga';
