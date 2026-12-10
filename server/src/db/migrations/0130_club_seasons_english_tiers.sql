-- English seasons pages write the division as a bare tier number too, and only
-- Germany's were read that way (migration 0126).
--
-- "List of Coventry City F.C. seasons" has a Tier column — 1, 2, 3 or 4 — so
-- all 108 of its seasons were stored under a league called "1" or "2", which
-- is in no round and is not the name of anything. The damage is the same as
-- the German case: CLUB_SEASON_LEAGUE in services/tenable.ts suppresses its
-- career-statistics branch for any club-season that already has a non-null
-- club_seasons league, so a row saying "1" actively switched off the inference
-- that would have read "Premier League" off another player's table.
--
-- Youssef Chippo is the case that found it. His article has no career
-- statistics table, only an infobox, so his two Premier League seasons at
-- Coventry rested entirely on this column. They resolved to nothing and he had
-- no Premier League record at all — on "Moroccan Premier League players (most
-- goals)" he was not a near miss, he was absent, and the guess came back red.
--
-- This repairs the rows already stored. services/scraper.ts fixes the scrape
-- that writes new ones; the duplication is deliberate and bounded, exactly as
-- 0126 and 0082 did it.

-- English clubs only, decided the way isEnglishClub decides it: a club whose
-- players' career statistics name a division only England has. A bare "1" is a
-- tier on any country's page and means the Premier League on no other.
--
-- Spelt out at each statement rather than gathered into a temporary table,
-- because the runner wraps a whole migration in one transaction and a temp
-- table outlives the statement that made it.
--
-- Every rule is year-gated, because a tier is not a competition and England
-- renamed all four of them. Tier 1 was the First Division until the Premier
-- League broke away in 1992-93, which moved every tier below it down a name;
-- the second tier was then called the First Division until 2004-05, and this
-- codebase stores that competition as EFL Championship — the rule migration
-- 0082 already applied to the career-statistics rows.
--
-- Tiers 3 and 4 are mapped from 1958 only. Before that the third tier was two
-- regional divisions and there was no fourth at all, so a bare "3" on a 1930s
-- row names no competition and is left exactly as it is.

UPDATE club_seasons SET league = 'First Division'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year <= 1991
  AND division_raw = '1'
  AND league <> 'First Division';

UPDATE club_seasons SET league = 'Premier League'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year >= 1992
  AND division_raw = '1'
  AND league <> 'Premier League';

UPDATE club_seasons SET league = 'Second Division'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year <= 1991
  AND division_raw = '2'
  AND league <> 'Second Division';

UPDATE club_seasons SET league = 'EFL Championship'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year >= 1992
  AND division_raw = '2'
  AND league <> 'EFL Championship';

UPDATE club_seasons SET league = 'Third Division'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND ((season_year BETWEEN 1958 AND 1991 AND division_raw = '3')
       OR (season_year BETWEEN 1992 AND 2003 AND division_raw = '4'))
  AND league <> 'Third Division';

UPDATE club_seasons SET league = 'Second Division'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year BETWEEN 1992 AND 2003
  AND division_raw = '3'
  AND league <> 'Second Division';

UPDATE club_seasons SET league = 'League One'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year >= 2004
  AND division_raw = '3'
  AND league <> 'League One';

UPDATE club_seasons SET league = 'Fourth Division'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year BETWEEN 1958 AND 1991
  AND division_raw = '4'
  AND league <> 'Fourth Division';

UPDATE club_seasons SET league = 'League Two'
WHERE club IN (
    SELECT DISTINCT REPLACE(club, ' (loan)', '') FROM career_statistics
    WHERE division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')
  )
  AND season_year >= 2004
  AND division_raw = '4'
  AND league <> 'League Two';
