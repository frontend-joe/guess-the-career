-- Ferrie Bodde, entered by hand.
--
-- His article has an infobox and no career-statistics table, so the league
-- rounds could only ever estimate him: 54 Swansea appearances shared evenly
-- over five seasons gives League One eleven of them. He played 33.
--
-- The split is on Wikipedia, just not in a table of his. His article's prose
-- gives 33 league matches in 2007-08; Swansea's season pages give 17 (7
-- goals) in 2008-09 and 4 in 2009-10. That is his 54 exactly, and the goals
-- left over from his 13 are the 6 for 2007-08. He did not play again.
--
-- Cup games are not known, so total_apps is left NULL rather than guessed.

INSERT OR IGNORE INTO footballers
  (name, wikipedia_url, nationality, position, born, birthplace, height_cm,
   first_name, surname, name_split_reason)
VALUES
  ('Ferrie Bodde', 'https://en.wikipedia.org/wiki/Ferrie_Bodde', 'Netherlands',
   'Midfielder', '1982-05-05', 'Delft, Netherlands', 177,
   'Ferrie', 'Bodde', 'first name + surname');

INSERT INTO career_stints
  (footballer_id, sort_order, years, club, club_wikipedia_url, apps, goals, stint_type)
SELECT f.id, v.ord, v.years, v.club, v.url, v.apps, v.goals, v.kind
FROM footballers f
JOIN (
  SELECT 0 AS ord, '2000–2007' AS years, 'ADO Den Haag' AS club,
         'https://en.wikipedia.org/wiki/ADO_Den_Haag' AS url,
         159 AS apps, 11 AS goals, 'senior' AS kind
  UNION ALL
  SELECT 1, '2007–2012', 'Swansea City',
         'https://en.wikipedia.org/wiki/Swansea_City_A.F.C.', 54, 13, 'senior'
) v
WHERE f.wikipedia_url = 'https://en.wikipedia.org/wiki/Ferrie_Bodde'
  AND NOT EXISTS (SELECT 1 FROM career_stints s WHERE s.footballer_id = f.id);

INSERT INTO career_statistics
  (footballer_id, sort_order, club, club_wikipedia_url, season, division, league,
   league_apps, league_goals)
SELECT f.id, v.ord, 'Swansea City',
       'https://en.wikipedia.org/wiki/Swansea_City_A.F.C.',
       v.season, v.division, v.league, v.apps, v.goals
FROM footballers f
JOIN (
  SELECT 0 AS ord, '2007–08' AS season, 'League One' AS division,
         'League One' AS league, 33 AS apps, 6 AS goals
  UNION ALL SELECT 1, '2008–09', 'Championship', 'EFL Championship', 17, 7
  UNION ALL SELECT 2, '2009–10', 'Championship', 'EFL Championship', 4, 0
) v
WHERE f.wikipedia_url = 'https://en.wikipedia.org/wiki/Ferrie_Bodde'
  AND NOT EXISTS (SELECT 1 FROM career_statistics c WHERE c.footballer_id = f.id);
