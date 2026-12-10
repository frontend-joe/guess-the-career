-- One spell stored twice because Wikipedia restated its years.
--
-- 0117 and 0118 collapsed the rows that differed by the spelling of the club.
-- This is the other axis. The duplicate check in every game's top-up compared
-- the years letter for letter, and Wikipedia rewrites them: Luis Suárez's
-- second spell at Nacional was "2022–2023" when it was first scraped and is
-- "2022" today, so the next game to top him up stored it a second time. His
-- card listed Nacional three times, and Grêmio twice.
--
-- The hard part is that "2002" and "2002–2003" at one club are usually two
-- REAL spells — Jermaine Pennant was loaned to Watford in the spring and then
-- again for the following season, and Wikipedia prints both. A survey of the
-- stint table found sixteen pairs shaped like that and every one was genuine.
-- What separates them is the numbers: two different loans have two different
-- appearance counts, and one spell written down twice has the same count
-- twice. So the sweep needs the years to overlap AND the appearances and the
-- goals to be identical and known. Southall has two real Shrewsbury rows with
-- no numbers at all on either, which is why unknown is not a match.
--
-- Same rules as 0117 and 0118 otherwise: the earliest row wins, because its
-- sort_order is the real career order, but it takes the later scrape's text,
-- which is the one Wikipedia prints today. A loan and a permanent transfer
-- stay two spells.

UPDATE career_stints AS k
SET
  years = COALESCE((
    SELECT d.years FROM career_stints d
     WHERE d.footballer_id = k.footballer_id
       AND d.stint_type = k.stint_type
       AND club_key(d.club) = club_key(k.club)
       AND (d.club LIKE '→%') = (k.club LIKE '→%')
       AND d.years <> k.years AND spells_overlap(d.years, k.years)
       AND d.apps IS k.apps AND d.goals IS k.goals
       AND k.apps IS NOT NULL AND k.goals IS NOT NULL
       AND d.id > k.id
     ORDER BY d.id DESC LIMIT 1), k.years),
  club_wikipedia_url = COALESCE(k.club_wikipedia_url, (
    SELECT d.club_wikipedia_url FROM career_stints d
     WHERE d.footballer_id = k.footballer_id
       AND d.stint_type = k.stint_type
       AND club_key(d.club) = club_key(k.club)
       AND (d.club LIKE '→%') = (k.club LIKE '→%')
       AND d.years <> k.years AND spells_overlap(d.years, k.years)
       AND d.apps IS k.apps AND d.goals IS k.goals
       AND k.apps IS NOT NULL AND k.goals IS NOT NULL
       AND d.id > k.id AND d.club_wikipedia_url IS NOT NULL
     ORDER BY d.id DESC LIMIT 1))
WHERE EXISTS (
  SELECT 1 FROM career_stints d
   WHERE d.footballer_id = k.footballer_id
     AND d.stint_type = k.stint_type
     AND club_key(d.club) = club_key(k.club)
     AND (d.club LIKE '→%') = (k.club LIKE '→%')
     AND d.years <> k.years AND spells_overlap(d.years, k.years)
     AND d.apps IS k.apps AND d.goals IS k.goals
     AND k.apps IS NOT NULL AND k.goals IS NOT NULL
     AND d.id > k.id);

DELETE FROM career_stints
 WHERE id IN (
   SELECT d.id FROM career_stints d
     JOIN career_stints k
       ON k.footballer_id = d.footballer_id
      AND k.stint_type = d.stint_type
      AND club_key(k.club) = club_key(d.club)
      AND (k.club LIKE '→%') = (d.club LIKE '→%')
      AND spells_overlap(k.years, d.years)
      AND k.apps IS d.apps AND k.goals IS d.goals
      AND k.apps IS NOT NULL AND k.goals IS NOT NULL
      AND k.id < d.id);
