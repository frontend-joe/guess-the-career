-- "League 1" is League One, and no round had ever heard of it.
--
-- English seasons pages abbreviate the division every way there is: "League
-- 1", "Lge 1", "L1", "Lg1", "EFL One", "Chmp". Each was stored verbatim, and
-- club_seasons is the only thing that places a player whose article has no
-- career-statistics table. Ferrie Bodde found it: 54 Swansea appearances from
-- 2007, 33 of them in League One, credited with none because Swansea's season
-- was filed under "League 1".
--
-- services/scraper.ts fixes the scrape that writes new rows; this repairs the
-- stored ones, as 0126, 0129 and 0130 did.
--
-- English clubs only, because Alloa's "L1" is Scottish and Dijon's is Ligue 1.
-- The second condition is the same veto isEnglishClub applies: one stray row
-- naming an English division does not make a club English when most of its
-- rows say Scotland or France. TRIM's second argument strips the footnote
-- marks some pages hang on the cell.

UPDATE club_seasons SET league = 'League One'
WHERE season_year >= 2004
  AND LOWER(TRIM(league, ' †‡*§')) IN
    ('league 1', 'lge 1', 'lge1', 'lg 1', 'lg1', 'l1', 'fl1', 'one', 'league one',
     'efl one', 'efl leagueone', 'efl league 1', 'football leagueone')
  AND league <> 'League One'
  AND club IN (
    SELECT REPLACE(club, ' (loan)', '') FROM career_statistics
    GROUP BY 1
    HAVING MAX(division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')) = 1
    AND SUM(COALESCE(league, division) IN
      ('Premier League', 'EFL Championship', 'League One', 'League Two')) >=
        SUM(COALESCE(league, division) LIKE 'Scottish%'
            OR COALESCE(league, division) LIKE 'Ligue %')
  );

UPDATE club_seasons SET league = 'EFL Championship'
WHERE season_year >= 2004
  AND LOWER(TRIM(league, ' †‡*§')) IN
    ('champ', 'chmp', 'cha', 'championship', 'cchampionship', 'efl championship')
  AND league <> 'EFL Championship'
  AND club IN (
    SELECT REPLACE(club, ' (loan)', '') FROM career_statistics
    GROUP BY 1
    HAVING MAX(division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')) = 1
    AND SUM(COALESCE(league, division) IN
      ('Premier League', 'EFL Championship', 'League One', 'League Two')) >=
        SUM(COALESCE(league, division) LIKE 'Scottish%'
            OR COALESCE(league, division) LIKE 'Ligue %')
  );

UPDATE club_seasons SET league = 'Premier League'
WHERE season_year >= 1992
  AND LOWER(TRIM(league, ' †‡*§')) IN ('prem', 'pl', 'premier league', 'bpremier league')
  AND league <> 'Premier League'
  AND club IN (
    SELECT REPLACE(club, ' (loan)', '') FROM career_statistics
    GROUP BY 1
    HAVING MAX(division IN
      ('Premier League', 'Championship', 'Second Division', 'Third Division',
       'Fourth Division', 'League One', 'League Two')) = 1
    AND SUM(COALESCE(league, division) IN
      ('Premier League', 'EFL Championship', 'League One', 'League Two')) >=
        SUM(COALESCE(league, division) LIKE 'Scottish%'
            OR COALESCE(league, division) LIKE 'Ligue %')
  );
