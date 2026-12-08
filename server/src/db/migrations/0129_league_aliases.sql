-- One competition, several spellings — the stored rows.
--
-- LEAGUE_ALIASES in services/scraper.ts fixes the scrape that writes new rows;
-- this repairs the ones already there, the same way migration 0126 did for the
-- German abbreviations and 0082 for "First Division". The duplication is
-- deliberate and bounded: without it the history stays wrong until every page
-- happens to be scraped again.
--
-- What it cost: Kevin Gallacher's 198 Premier League appearances and 55 goals
-- for Coventry, Blackburn and Newcastle are all filed under "FA Premier
-- League", so he was absent from "Premier League players named Kevin" where
-- his 55 goals place him sixth, between Kevin Nolan and Kevin Doyle.
--
-- Only `league` is rewritten. `division` keeps the raw cell text as scraped —
-- that column is the record of what the page actually said, and every query
-- reads COALESCE(league, division), so the canonical name wins where there is
-- one. Same split as 0082.

UPDATE career_statistics SET league = 'Premier League' WHERE league = 'FA Premier League';
UPDATE career_statistics SET league = 'EFL Championship' WHERE league = 'The Championship';
UPDATE career_statistics SET league = 'EFL Championship' WHERE league = 'English Championship';
UPDATE career_statistics SET league = 'EFL Championship' WHERE league = 'League Championship';
UPDATE career_statistics SET league = 'League One' WHERE league = 'EFL League One';
UPDATE career_statistics SET league = 'League One' WHERE league = 'Football League One';
UPDATE career_statistics SET league = 'League Two' WHERE league = 'EFL League Two';
UPDATE career_statistics SET league = 'National League' WHERE league = 'National league';
UPDATE career_statistics SET league = 'Isthmian League Premier Division' WHERE league = 'Isthmian Premier Division';
UPDATE career_statistics SET league = 'Southern League Premier Division' WHERE league = 'Southern Football League Premier Division';
UPDATE career_statistics SET league = 'Southern League Premier' WHERE league = 'Southern Premier';
UPDATE career_statistics SET league = 'Southern League Premier Central' WHERE league = 'Southern Premier Central';
UPDATE career_statistics SET league = 'Southern League Division One Central' WHERE league = 'Southern Division One Central';
UPDATE career_statistics SET league = 'Wessex League Premier Division' WHERE league = 'Wessex Premier Division';
UPDATE career_statistics SET league = 'Eastern Counties League Division One North' WHERE league = 'Eastern Counties Division One North';
UPDATE career_statistics SET league = 'North West Counties League Premier Division' WHERE league = 'North West Counties Football League Premier Division';
UPDATE career_statistics SET league = 'West of Scotland League First Division' WHERE league = 'West of Scotland First Division';
UPDATE career_statistics SET league = '1.Lig' WHERE league = '1. Lig';
UPDATE career_statistics SET league = 'Süper Lig' WHERE league = 'Super Lig';
UPDATE career_statistics SET league = 'Argentine Primera División' WHERE league = 'Argentine Primera Division';
UPDATE career_statistics SET league = 'Primera División' WHERE league = 'Primera Divisíon';
UPDATE career_statistics SET league = 'Série A' WHERE league = 'Serié A';
UPDATE career_statistics SET league = 'CFA 2' WHERE league = 'CFA2';
UPDATE career_statistics SET league = 'Regionalliga Süd' WHERE league = 'Regionalliga - Süd';
UPDATE career_statistics SET league = 'Serbian SuperLiga' WHERE league = 'Serbian Superliga';
UPDATE career_statistics SET league = 'Slovak Super Liga' WHERE league = 'Slovak Superliga';
UPDATE career_statistics SET league = 'Slovak First League' WHERE league = 'Slovak First Football League';
UPDATE career_statistics SET league = 'J.League' WHERE league = 'J League';
UPDATE career_statistics SET league = 'J.League Division 1' WHERE league = 'J. League Division 1';
UPDATE career_statistics SET league = 'Football League Greece' WHERE league = 'Football League (Greece)';
UPDATE career_statistics SET league = 'Hong Kong First Division League' WHERE league = 'Hong Kong First Division';
UPDATE career_statistics SET league = 'UAE Pro League' WHERE league = 'UAE Pro-League';
UPDATE career_statistics SET league = 'UAE Football League' WHERE league = 'UAE League';
UPDATE career_statistics SET league = 'UAE First Division' WHERE league = 'UAE First Division League';

UPDATE club_seasons SET league = 'Premier League' WHERE league = 'FA Premier League';
UPDATE club_seasons SET league = 'EFL Championship' WHERE league = 'The Championship';
UPDATE club_seasons SET league = 'EFL Championship' WHERE league = 'English Championship';
UPDATE club_seasons SET league = 'EFL Championship' WHERE league = 'League Championship';
UPDATE club_seasons SET league = 'League One' WHERE league = 'EFL League One';
UPDATE club_seasons SET league = 'League One' WHERE league = 'Football League One';
UPDATE club_seasons SET league = 'League Two' WHERE league = 'EFL League Two';
UPDATE club_seasons SET league = 'National League' WHERE league = 'National league';
UPDATE club_seasons SET league = 'Isthmian League Premier Division' WHERE league = 'Isthmian Premier Division';
UPDATE club_seasons SET league = 'Southern League Premier Division' WHERE league = 'Southern Football League Premier Division';
UPDATE club_seasons SET league = 'Southern League Premier' WHERE league = 'Southern Premier';
UPDATE club_seasons SET league = 'Southern League Premier Central' WHERE league = 'Southern Premier Central';
UPDATE club_seasons SET league = 'Southern League Division One Central' WHERE league = 'Southern Division One Central';
UPDATE club_seasons SET league = 'Wessex League Premier Division' WHERE league = 'Wessex Premier Division';
UPDATE club_seasons SET league = 'Eastern Counties League Division One North' WHERE league = 'Eastern Counties Division One North';
UPDATE club_seasons SET league = 'North West Counties League Premier Division' WHERE league = 'North West Counties Football League Premier Division';
UPDATE club_seasons SET league = 'West of Scotland League First Division' WHERE league = 'West of Scotland First Division';
UPDATE club_seasons SET league = '1.Lig' WHERE league = '1. Lig';
UPDATE club_seasons SET league = 'Süper Lig' WHERE league = 'Super Lig';
UPDATE club_seasons SET league = 'Argentine Primera División' WHERE league = 'Argentine Primera Division';
UPDATE club_seasons SET league = 'Primera División' WHERE league = 'Primera Divisíon';
UPDATE club_seasons SET league = 'Série A' WHERE league = 'Serié A';
UPDATE club_seasons SET league = 'CFA 2' WHERE league = 'CFA2';
UPDATE club_seasons SET league = 'Regionalliga Süd' WHERE league = 'Regionalliga - Süd';
UPDATE club_seasons SET league = 'Serbian SuperLiga' WHERE league = 'Serbian Superliga';
UPDATE club_seasons SET league = 'Slovak Super Liga' WHERE league = 'Slovak Superliga';
UPDATE club_seasons SET league = 'Slovak First League' WHERE league = 'Slovak First Football League';
UPDATE club_seasons SET league = 'J.League' WHERE league = 'J League';
UPDATE club_seasons SET league = 'J.League Division 1' WHERE league = 'J. League Division 1';
UPDATE club_seasons SET league = 'Football League Greece' WHERE league = 'Football League (Greece)';
UPDATE club_seasons SET league = 'Hong Kong First Division League' WHERE league = 'Hong Kong First Division';
UPDATE club_seasons SET league = 'UAE Pro League' WHERE league = 'UAE Pro-League';
UPDATE club_seasons SET league = 'UAE Football League' WHERE league = 'UAE League';
UPDATE club_seasons SET league = 'UAE First Division' WHERE league = 'UAE First Division League';

-- "First Division" is two English competitions under one name: the top flight
-- until 1991-92, then the second tier until it was renamed the Championship in
-- 2004-05. Migration 0082 resolved that by season, but keyed on the exact
-- string 'First Division', so rows spelt "Football League First Division" or
-- "English First Division" were never reached and have read as the top flight
-- ever since. Every stored row under either spelling is 1996-97 to 2002-03 —
-- Kinkladze and McInnes at Man City and West Brom, Riedle at Fulham, Lombardo
-- at Crystal Palace, Prosinečki at Portsmouth — so all of them are the second
-- tier. The season gate is kept anyway rather than hard-coded, so a pre-1992
-- row scraped later lands on the top flight instead of the Championship.
--
-- No country test is needed here, unlike 0082: both spellings name the English
-- competition outright.
UPDATE career_statistics
SET league = CASE
  WHEN CAST(SUBSTR(season, 1, 4) AS INTEGER) <= 1991 THEN 'First Division'
  ELSE 'EFL Championship'
END
WHERE league IN ('Football League First Division', 'English First Division')
  AND season GLOB '[0-9][0-9][0-9][0-9]*'
  AND CAST(SUBSTR(season, 1, 4) AS INTEGER) <= 2003;

-- Anything outside that window is left under its own spelling. Post-2004 there
-- is no English First Division to mean, so a row there is a foreign league
-- sharing the name, and guessing which would be worse than leaving it out.
